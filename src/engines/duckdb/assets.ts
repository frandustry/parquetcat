interface WasmManifest {
  version: string
  totalBytes: number
  parts: Array<{ file: string; bytes: number }>
}

export interface LoadedDuckDbWasm {
  url: string
  version: string
  totalBytes: number
  revoke: () => void
}

const MAX_WASM_BYTES = 256 * 1024 * 1024
const MAX_PART_BYTES = 25 * 1024 * 1024
const PART_FILE_PATTERN = /^[A-Za-z0-9._-]+\.wasm$/

function manifestUrl(): string {
  const base = import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`
  return `${base}duckdb/duckdb-eh-manifest.json`
}

function validateManifest(value: unknown): WasmManifest {
  if (!value || typeof value !== 'object') throw new Error('Invalid DuckDB Wasm manifest.')
  const candidate = value as Partial<WasmManifest>
  if (typeof candidate.version !== 'string' || candidate.version.length > 50) {
    throw new Error('Invalid DuckDB Wasm manifest version.')
  }
  if (
    !Number.isSafeInteger(candidate.totalBytes) ||
    (candidate.totalBytes ?? 0) < 1 ||
    (candidate.totalBytes ?? 0) > MAX_WASM_BYTES
  ) {
    throw new Error('Invalid DuckDB Wasm size.')
  }
  if (!Array.isArray(candidate.parts) || candidate.parts.length < 1 || candidate.parts.length > 12) {
    throw new Error('Invalid DuckDB Wasm part list.')
  }
  let sum = 0
  const seen = new Set<string>()
  const parts = candidate.parts.map(part => {
    if (!part || typeof part.file !== 'string' || !PART_FILE_PATTERN.test(part.file)) {
      throw new Error('Invalid DuckDB Wasm part name.')
    }
    if (seen.has(part.file)) throw new Error('Duplicate DuckDB Wasm part name.')
    seen.add(part.file)
    if (
      !Number.isSafeInteger(part.bytes) ||
      part.bytes < 1 ||
      part.bytes > MAX_PART_BYTES
    ) {
      throw new Error('Invalid DuckDB Wasm part size.')
    }
    sum += part.bytes
    return { file: part.file, bytes: part.bytes }
  })
  if (sum !== candidate.totalBytes) {
    throw new Error('DuckDB Wasm part sizes do not add up to the manifest total.')
  }
  return {
    version: candidate.version,
    totalBytes: candidate.totalBytes,
    parts,
  }
}

/**
 * Fetch the versioned, same-origin DuckDB Wasm parts and assemble them into a
 * Blob URL. Splitting avoids Cloudflare's 25 MiB per-asset static upload ceiling without
 * introducing a CDN or backend. The URL is revoked after instantiation.
 */
export async function loadDuckDbWasm(signal?: AbortSignal): Promise<LoadedDuckDbWasm> {
  const url = manifestUrl()
  const response = await fetch(url, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...(signal ? { signal } : {}),
  })
  if (!response.ok) {
    throw new Error(`DuckDB Wasm manifest could not be loaded (HTTP ${response.status}).`)
  }
  const manifest = validateManifest(await response.json())
  const baseUrl = new URL(url, window.location.origin)
  const partUrls = manifest.parts.map(part => {
    const resolved = new URL(part.file, baseUrl)
    if (resolved.origin !== window.location.origin) {
      throw new Error('DuckDB Wasm parts must be same-origin.')
    }
    return { url: resolved.toString(), bytes: part.bytes }
  })

  const buffers = await Promise.all(
    partUrls.map(async part => {
      const partResponse = await fetch(part.url, {
        credentials: 'same-origin',
        ...(signal ? { signal } : {}),
      })
      if (!partResponse.ok) {
        throw new Error(`DuckDB Wasm part could not be loaded (HTTP ${partResponse.status}).`)
      }
      const buffer = await partResponse.arrayBuffer()
      if (buffer.byteLength !== part.bytes) {
        throw new Error('A DuckDB Wasm part had an unexpected size.')
      }
      return buffer
    }),
  )
  const blob = new Blob(buffers, { type: 'application/wasm' })
  const objectUrl = URL.createObjectURL(blob)
  return {
    url: objectUrl,
    version: manifest.version,
    totalBytes: manifest.totalBytes,
    revoke: () => URL.revokeObjectURL(objectUrl),
  }
}
