import { jitterDelay, parseRetryAfter, sleep, withTimeout } from '../utils/async.js'
import { StorageError, type StorageTelemetry } from './types.js'
import { HttpRangeFile } from './http.js'
import { detectFormatFromDriveMetadata } from '../formats.js'

export const DRIVE_API_ORIGIN = 'https://www.googleapis.com'
export const DRIVE_FILE_FIELDS = [
  'id',
  'name',
  'mimeType',
  'size',
  'version',
  'md5Checksum',
  'modifiedTime',
  'trashed',
  'capabilities(canDownload)',
  'shortcutDetails(targetId,targetMimeType)',
].join(',')

export interface DriveFileMetadata {
  id: string
  name: string
  mimeType: string
  size: number
  version?: string
  md5Checksum?: string
  modifiedTime?: string
  trashed: boolean
  canDownload: boolean
  shortcut: boolean
}

export interface DriveMetadataResponse {
  id?: unknown
  name?: unknown
  mimeType?: unknown
  size?: unknown
  version?: unknown
  md5Checksum?: unknown
  modifiedTime?: unknown
  trashed?: unknown
  capabilities?: { canDownload?: unknown } | undefined
  shortcutDetails?: { targetId?: unknown; targetMimeType?: unknown } | undefined
}

export interface DriveFetchOptions {
  tokenProvider: () => Promise<string> | string
  resourceKey?: string | undefined
  signal?: AbortSignal | undefined
  fetchImpl?: typeof fetch | undefined
  timeoutMs?: number | undefined
  maxAttempts?: number | undefined
  random?: (() => number) | undefined
}

const DRIVE_ID_PATTERN = /^[A-Za-z0-9_-]{1,200}$/
const RESOURCE_KEY_PATTERN = /^[A-Za-z0-9_-]{1,200}$/
const SHORTCUT_MIME_TYPE = 'application/vnd.google-apps.shortcut'

export function isValidDriveId(value: string): boolean {
  return DRIVE_ID_PATTERN.test(value)
}

export function isValidResourceKey(value: string): boolean {
  return RESOURCE_KEY_PATTERN.test(value)
}

export function isParquetFileName(name: string): boolean {
  return name.toLowerCase().endsWith('.parquet')
}

export function isParquetDriveFile(name: string, mimeType: string): boolean {
  if (isParquetFileName(name)) return true
  return mimeType === 'application/vnd.apache.parquet' || mimeType === 'application/x-parquet'
}

export function isSupportedDriveFile(name: string, mimeType: string): boolean {
  return detectFormatFromDriveMetadata(name, mimeType) !== null
}

export function driveMetadataUrl(fileId: string): string {
  if (!isValidDriveId(fileId)) throw new StorageError('invalid-argument', 'Invalid Drive file ID.')
  const url = new URL(`${DRIVE_API_ORIGIN}/drive/v3/files/${encodeURIComponent(fileId)}`)
  url.searchParams.set('fields', DRIVE_FILE_FIELDS)
  url.searchParams.set('supportsAllDrives', 'true')
  return url.toString()
}

export function driveMediaUrl(fileId: string): string {
  if (!isValidDriveId(fileId)) throw new StorageError('invalid-argument', 'Invalid Drive file ID.')
  const url = new URL(`${DRIVE_API_ORIGIN}/drive/v3/files/${encodeURIComponent(fileId)}`)
  url.searchParams.set('alt', 'media')
  url.searchParams.set('supportsAllDrives', 'true')
  return url.toString()
}

export function driveResourceKeyHeader(fileId: string, resourceKey: string): string {
  if (!isValidDriveId(fileId) || !isValidResourceKey(resourceKey)) {
    throw new StorageError('invalid-argument', 'Invalid Drive resource key.')
  }
  return `${fileId}/${resourceKey}`
}

export function parseDriveSize(value: unknown): number {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new StorageError('invalid-range-response', 'Google Drive did not return a file size.')
  }
  const text = String(value).trim()
  if (!/^\d+$/.test(text)) {
    throw new StorageError('invalid-range-response', 'Google Drive returned an invalid file size.')
  }
  const size = BigInt(text)
  if (size <= 0n) {
    throw new StorageError('invalid-range-response', 'Google Drive reported an empty file.')
  }
  if (size > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new StorageError(
      'invalid-range-response',
      'This file is too large for the browser to address safely.',
    )
  }
  return Number(size)
}

export function normalizeDriveMetadata(raw: DriveMetadataResponse): DriveFileMetadata {
  if (typeof raw.id !== 'string' || !isValidDriveId(raw.id)) {
    throw new StorageError('invalid-range-response', 'Google Drive returned an invalid file ID.')
  }
  if (typeof raw.name !== 'string' || raw.name.length === 0 || raw.name.length > 1000) {
    throw new StorageError('invalid-range-response', 'Google Drive returned an invalid file name.')
  }
  if (typeof raw.mimeType !== 'string') {
    throw new StorageError('invalid-range-response', 'Google Drive returned an invalid MIME type.')
  }
  if (raw.trashed === true) {
    throw new StorageError('not-found', 'This file is in the Google Drive trash.')
  }
  if (raw.mimeType === SHORTCUT_MIME_TYPE || raw.shortcutDetails !== undefined) {
    throw new StorageError(
      'invalid-argument',
      'Google Drive shortcuts are not supported. Open the target file directly.',
    )
  }
  if (!isSupportedDriveFile(raw.name, raw.mimeType)) {
    throw new StorageError(
      'unsupported',
      'This Google Drive file type is not supported. ParquetCat opens Parquet, CSV, TSV, JSON, NDJSON, Excel .xlsx, SQLite and DuckDB files read-only.',
    )
  }
  if (raw.capabilities && raw.capabilities.canDownload === false) {
    throw new StorageError(
      'permission-denied',
      'The file owner has disabled downloads for this file, so ParquetCat cannot read its bytes.',
    )
  }
  return {
    id: raw.id,
    name: raw.name,
    mimeType: raw.mimeType,
    size: parseDriveSize(raw.size),
    ...(typeof raw.version === 'string' && raw.version ? { version: raw.version } : {}),
    ...(typeof raw.md5Checksum === 'string' && /^[a-f0-9]{32}$/i.test(raw.md5Checksum)
      ? { md5Checksum: raw.md5Checksum }
      : {}),
    ...(typeof raw.modifiedTime === 'string' ? { modifiedTime: raw.modifiedTime } : {}),
    trashed: false,
    canDownload: raw.capabilities?.canDownload !== false,
    shortcut: false,
  }
}

async function validToken(provider: () => Promise<string> | string): Promise<string> {
  const token = await provider()
  if (typeof token !== 'string' || token.length < 10 || /[\s\r\n]/.test(token)) {
    throw new StorageError('auth-required', 'Google Drive authorization is required.')
  }
  return token
}

function driveHeaders(token: string, fileId?: string, resourceKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  }
  if (fileId && resourceKey) {
    headers['X-Goog-Drive-Resource-Keys'] = driveResourceKeyHeader(fileId, resourceKey)
  }
  return headers
}

async function parseDriveError(response: Response): Promise<string | undefined> {
  try {
    const text = await response.text()
    if (text.length > 4000) return text.slice(0, 4000)
    const parsed: unknown = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && 'error' in parsed) {
      const error = (parsed as { error?: { message?: unknown; errors?: unknown[] } }).error
      if (!error || typeof error !== 'object') return text.slice(0, 500)
      const reasons = Array.isArray(error.errors)
        ? error.errors
            .map(item =>
              item && typeof item === 'object' && 'reason' in item
                ? String((item as { reason?: unknown }).reason)
                : '',
            )
            .filter(Boolean)
            .join(', ')
        : ''
      const message = typeof error.message === 'string' ? error.message : ''
      return [reasons, message].filter(Boolean).join(': ').slice(0, 1000)
    }
    return text.slice(0, 500)
  } catch {
    return undefined
  }
}

function isRateLimitDetail(detail: string | undefined): boolean {
  const text = detail?.toLowerCase() ?? ''
  return (
    text.includes('ratelimitexceeded') ||
    text.includes('userratelimitexceeded') ||
    text.includes('downloadquotaexceeded')
  )
}

/**
 * Fetch Drive metadata (never media bytes) and reject unsupported files before
 * any range request is attempted. Tokens are used only in headers.
 */
export async function fetchDriveFileMetadata(
  fileId: string,
  options: DriveFetchOptions,
): Promise<DriveFileMetadata> {
  if (!isValidDriveId(fileId)) {
    throw new StorageError('invalid-argument', 'Invalid Google Drive file ID.')
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3)
  const timeoutMs = options.timeoutMs ?? 20_000
  const random = options.random ?? Math.random
  let lastError: StorageError | null = null

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (options.signal?.aborted) {
      throw new StorageError('aborted', 'The request was cancelled.')
    }
    let token: string
    try {
      token = await validToken(options.tokenProvider)
    } catch (error) {
      if (error instanceof StorageError) throw error
      throw new StorageError('auth-required', 'Google Drive authorization is required.', {
        detail: error instanceof Error ? error.message : undefined,
      })
    }
    const timeout = withTimeout(options.signal, timeoutMs)
    let retryAfterMs: number | null = null
    try {
      const response = await fetchImpl(driveMetadataUrl(fileId), {
        method: 'GET',
        headers: driveHeaders(token, fileId, options.resourceKey),
        signal: timeout.signal,
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'follow',
        referrerPolicy: 'no-referrer',
      })
      if (response.ok) {
        let raw: DriveMetadataResponse
        try {
          raw = (await response.json()) as DriveMetadataResponse
        } catch (error) {
          throw new StorageError(
            'invalid-range-response',
            'Google Drive returned unreadable metadata.',
            { cause: error },
          )
        }
        const metadata = normalizeDriveMetadata(raw)
        if (metadata.id !== fileId) {
          throw new StorageError(
            'invalid-range-response',
            'Google Drive returned metadata for a different file.',
          )
        }
        return metadata
      }
      if (response.status === 401) {
        await response.body?.cancel().catch(() => undefined)
        throw new StorageError('auth-required', 'Google Drive authorization has expired or is missing.', {
          status: 401,
        })
      }
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined)
        throw new StorageError(
          'not-found',
          'The file was not found in Google Drive. It may have been deleted, or this account may not have access.',
          { status: 404 },
        )
      }
      if (response.status === 403) {
        const detail = await parseDriveError(response)
        if (isRateLimitDetail(detail)) {
          retryAfterMs = parseRetryAfter(response.headers.get('retry-after'))
          throw new StorageError('rate-limited', 'Google Drive is rate-limiting requests.', {
            status: 403,
            retryable: true,
            detail,
          })
        }
        throw new StorageError(
          'permission-denied',
          'Google Drive denied access to this file. If you just granted access, reconnect and try again.',
          { status: 403, detail },
        )
      }
      if (response.status === 429 || response.status >= 500) {
        await response.body?.cancel().catch(() => undefined)
        retryAfterMs = parseRetryAfter(response.headers.get('retry-after'))
        throw new StorageError(
          response.status === 429 ? 'rate-limited' : 'server',
          `Google Drive returned HTTP ${response.status}.`,
          { status: response.status, retryable: true },
        )
      }
      const detail = await parseDriveError(response)
      throw new StorageError('server', `Google Drive returned HTTP ${response.status}.`, {
        status: response.status,
        detail,
      })
    } catch (error) {
      const storageError =
        error instanceof StorageError
          ? error
          : options.signal?.aborted
            ? new StorageError('aborted', 'The request was cancelled.', { cause: error })
            : timeout.didTimeout()
              ? new StorageError('timeout', 'The Google Drive metadata request timed out.', {
                  cause: error,
                  retryable: true,
                })
              : new StorageError('network', 'Could not reach Google Drive.', {
                  cause: error,
                  retryable: true,
                })
      lastError = storageError
      if (!storageError.retryable || attempt >= maxAttempts) throw storageError
      const delay =
        retryAfterMs ?? jitterDelay(attempt - 1, 500, 8000, random)
      await sleep(delay, options.signal)
    } finally {
      timeout.cleanup()
    }
  }
  throw lastError ?? new StorageError('network', 'Could not reach Google Drive.')
}

export interface DriveFileOptions {
  metadata: DriveFileMetadata
  tokenProvider: () => Promise<string> | string
  resourceKey?: string | undefined
  telemetry?: StorageTelemetry | undefined
  fetchImpl?: typeof fetch | undefined
  maxAttempts?: number | undefined
  requestTimeoutMs?: number | undefined
  maxResponseBytes?: number | undefined
}

/**
 * Read-only Google Drive media adapter. Each attempt obtains the current token
 * from memory; tokens are only ever placed in the Authorization header.
 */
export class GoogleDriveFile extends HttpRangeFile {
  readonly metadata: DriveFileMetadata
  readonly resourceKey: string | undefined

  constructor(options: DriveFileOptions) {
    if (options.metadata.trashed) {
      throw new StorageError('not-found', 'This file is in the Google Drive trash.')
    }
    if (options.metadata.canDownload === false) {
      throw new StorageError(
        'permission-denied',
        'The file owner has disabled downloads for this file.',
      )
    }
    if (options.resourceKey && !isValidResourceKey(options.resourceKey)) {
      throw new StorageError('invalid-argument', 'Invalid Google Drive resource key.')
    }
    super({
      url: driveMediaUrl(options.metadata.id),
      name: options.metadata.name,
      size: options.metadata.size,
      headers: async () => {
        const token = await validToken(options.tokenProvider)
        return driveHeaders(token, options.metadata.id, options.resourceKey)
      },
      identity: {
        ...(options.metadata.version ? { version: options.metadata.version } : {}),
        ...(options.metadata.md5Checksum ? { md5Checksum: options.metadata.md5Checksum } : {}),
      },
      ...(options.telemetry ? { telemetry: options.telemetry } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.maxAttempts ? { maxAttempts: options.maxAttempts } : {}),
      ...(options.requestTimeoutMs ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
      ...(options.maxResponseBytes ? { maxResponseBytes: options.maxResponseBytes } : {}),
    })
    this.metadata = options.metadata
    this.resourceKey = options.resourceKey
  }
}
