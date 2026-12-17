import { describe, expect, it, vi } from 'vitest'
import {
  driveMetadataUrl,
  fetchDriveFileMetadata,
  GoogleDriveFile,
  isParquetDriveFile,
  normalizeDriveMetadata,
  parseDriveSize,
  type DriveMetadataResponse,
} from '../../../src/storage/drive.js'
import { StorageError, type HttpAttemptEvent } from '../../../src/storage/types.js'

const TOKEN = 'test-access-token-123456'
const FILE_ID = 'abcDEF1234567890_xyz-1234567890'

function metadata(overrides: Partial<DriveMetadataResponse> = {}): DriveMetadataResponse {
  return {
    id: FILE_ID,
    name: 'dataset.parquet',
    mimeType: 'application/octet-stream',
    size: '4096',
    version: '42',
    md5Checksum: 'd41d8cd98f00b204e9800998ecf8427e',
    modifiedTime: '2026-12-01T10:00:00.000Z',
    trashed: false,
    capabilities: { canDownload: true },
    ...overrides,
  }
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('Drive metadata validation', () => {
  it('accepts a parquet metadata payload', () => {
    const normalized = normalizeDriveMetadata(metadata())
    expect(normalized).toMatchObject({
      id: FILE_ID,
      name: 'dataset.parquet',
      size: 4096,
      version: '42',
      canDownload: true,
      trashed: false,
    })
  })

  it('rejects unsupported file types, shortcuts, trashed and non-downloadable files', () => {
    expect(() =>
      normalizeDriveMetadata(metadata({ name: 'photo.png', mimeType: 'image/png' })),
    ).toThrow(StorageError)
    expect(() =>
      normalizeDriveMetadata(metadata({ mimeType: 'application/vnd.google-apps.shortcut' })),
    ).toThrow(/shortcuts/i)
    expect(() => normalizeDriveMetadata(metadata({ trashed: true }))).toThrow(/trash/i)
    expect(() =>
      normalizeDriveMetadata(metadata({ capabilities: { canDownload: false } })),
    ).toThrow(/disabled downloads/i)
  })

  it('recognises parquet MIME types without an extension', () => {
    expect(isParquetDriveFile('data.bin', 'application/vnd.apache.parquet')).toBe(true)
    expect(isParquetDriveFile('data.PARQUET', 'application/octet-stream')).toBe(true)
    expect(isParquetDriveFile('data.bin', 'application/octet-stream')).toBe(false)
  })

  it('accepts supported non-Parquet formats and still rejects unsupported types', () => {
    for (const name of [
      'data.csv',
      'data.tsv',
      'data.json',
      'data.ndjson',
      'data.jsonl',
      'data.xlsx',
      'data.sqlite',
      'data.sqlite3',
      'data.db',
      'data.duckdb',
      'data.ddb',
    ]) {
      expect(normalizeDriveMetadata(metadata({ name, mimeType: 'application/octet-stream' })).name).toBe(name)
    }
    expect(normalizeDriveMetadata(metadata({ name: 'data.bin', mimeType: 'text/csv' })).name).toBe('data.bin')
    expect(() => normalizeDriveMetadata(metadata({ name: 'old.xls', mimeType: 'application/vnd.ms-excel' }))).toThrow(
      StorageError,
    )
    expect(() => normalizeDriveMetadata(metadata({ name: 'photo.png', mimeType: 'image/png' }))).toThrow(
      /not supported/i,
    )
  })

  it('validates sizes without converting through floating point', () => {
    expect(parseDriveSize('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER)
    expect(() => parseDriveSize('9007199254740992')).toThrow(/too large/i)
    expect(() => parseDriveSize('0')).toThrow(/empty/i)
    expect(() => parseDriveSize('12.5')).toThrow(/invalid/i)
    expect(() => parseDriveSize(undefined)).toThrow(/did not return/i)
  })

  it('builds metadata URLs without credentials', () => {
    const url = new URL(driveMetadataUrl(FILE_ID))
    expect(url.origin).toBe('https://www.googleapis.com')
    expect(url.pathname).toBe(`/drive/v3/files/${FILE_ID}`)
    expect(url.searchParams.get('fields')).toContain('capabilities(canDownload)')
    expect(url.toString()).not.toContain(TOKEN)
  })
})

describe('fetchDriveFileMetadata', () => {
  it('sends the token and resource key only as headers', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(metadata()))
    const result = await fetchDriveFileMetadata(FILE_ID, {
      tokenProvider: () => TOKEN,
      resourceKey: 'resource_key_123',
      fetchImpl: fetchImpl as typeof fetch,
    })
    expect(result.name).toBe('dataset.parquet')
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).not.toContain(TOKEN)
    expect(init.method).toBe('GET')
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
    expect((init.headers as Record<string, string>)['X-Goog-Drive-Resource-Keys']).toBe(
      `${FILE_ID}/resource_key_123`,
    )
  })

  it('maps 401, 404 and 403 responses to controlled errors', async () => {
    await expect(
      fetchDriveFileMetadata(FILE_ID, {
        tokenProvider: () => TOKEN,
        fetchImpl: (async () => new Response(null, { status: 401 })) as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'auth-required' })
    await expect(
      fetchDriveFileMetadata(FILE_ID, {
        tokenProvider: () => TOKEN,
        fetchImpl: (async () => new Response(null, { status: 404 })) as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'not-found' })
    await expect(
      fetchDriveFileMetadata(FILE_ID, {
        tokenProvider: () => TOKEN,
        fetchImpl: (async () =>
          jsonResponse(
            { error: { message: 'denied', errors: [{ reason: 'insufficientPermissions' }] } },
            403,
          )) as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('retries rate limits and then succeeds', async () => {
    let count = 0
    const fetchImpl = vi.fn(async () => {
      count += 1
      if (count === 1) {
        return jsonResponse(
          { error: { message: 'slow down', errors: [{ reason: 'rateLimitExceeded' }] } },
          403,
        )
      }
      return jsonResponse(metadata())
    })
    const result = await fetchDriveFileMetadata(FILE_ID, {
      tokenProvider: () => TOKEN,
      fetchImpl: fetchImpl as typeof fetch,
      random: () => 0,
    })
    expect(result.id).toBe(FILE_ID)
    expect(count).toBe(2)
  })

  it('rejects a metadata payload for a different file id', async () => {
    await expect(
      fetchDriveFileMetadata(FILE_ID, {
        tokenProvider: () => TOKEN,
        fetchImpl: (async () =>
          jsonResponse(metadata({ id: 'differentFileId1234567890' }))) as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'invalid-range-response' })
  })

  it('does not call fetch without a token', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    await expect(
      fetchDriveFileMetadata(FILE_ID, {
        tokenProvider: () => '',
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'auth-required' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('GoogleDriveFile', () => {
  const attempts: HttpAttemptEvent[] = []

  function mediaResponse(range: string, body: Uint8Array, extra: Record<string, string> = {}): Response {
    return new Response(body.slice().buffer as ArrayBuffer, {
      status: 206,
      headers: {
        'Content-Range': `bytes ${range}/4096`,
        'Content-Type': 'application/vnd.apache.parquet',
        ...extra,
      },
    })
  }

  it('sends Range and auth headers, and never puts the token in the URL', async () => {
    const fetchImpl = vi.fn(async () => mediaResponse('0-99', new Uint8Array(100)))
    const drive = new GoogleDriveFile({
      metadata: normalizeDriveMetadata(metadata()),
      tokenProvider: () => TOKEN,
      resourceKey: 'resource_key_123',
      fetchImpl: fetchImpl as typeof fetch,
      telemetry: { onHttpAttempt: event => attempts.push(event) },
      maxAttempts: 1,
    })
    const bytes = await drive.read(0, 100)
    expect(bytes.length).toBe(100)
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).not.toContain(TOKEN)
    expect(url).toContain('alt=media')
    expect((init.headers as Record<string, string>).Range).toBe('bytes=0-99')
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
    expect((init.headers as Record<string, string>)['X-Goog-Drive-Resource-Keys']).toBe(
      `${FILE_ID}/resource_key_123`,
    )
    expect(attempts[0]).toMatchObject({ status: 206, outcome: 'success' })
  })

  it('rejects a whole-file 200 for a partial range', async () => {
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array(4096), { status: 200 }))
    const drive = new GoogleDriveFile({
      metadata: normalizeDriveMetadata(metadata()),
      tokenProvider: () => TOKEN,
      fetchImpl: fetchImpl as typeof fetch,
      maxAttempts: 1,
    })
    await expect(drive.read(0, 100)).rejects.toMatchObject({
      code: 'unexpected-full-response',
    })
  })

  it('falls back to a clear auth error when the provider fails', async () => {
    const drive = new GoogleDriveFile({
      metadata: normalizeDriveMetadata(metadata()),
      tokenProvider: () => {
        throw new Error('expired')
      },
      fetchImpl: (async () => mediaResponse('0-9', new Uint8Array(10))) as typeof fetch,
      maxAttempts: 1,
    })
    await expect(drive.read(0, 10)).rejects.toMatchObject({ code: 'auth-required' })
  })
})
