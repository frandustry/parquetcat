import { StorageError } from '../../storage/types.js'

export type TextEncoding = 'utf-8' | 'utf-16' | 'latin-1'

const SAMPLE_BYTES = 64 * 1024

function abortedError(): StorageError {
  return new StorageError('aborted', 'The operation was cancelled.')
}

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false
  return prefix.every((value, index) => bytes[index] === value)
}

function hasNulByte(bytes: Uint8Array): boolean {
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] === 0) return true
  }
  return false
}

function isUtf8(bytes: Uint8Array, truncatedSample = false): boolean {
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    decoder.decode(bytes, { stream: true })
    decoder.decode()
    return true
  } catch {
    if (!truncatedSample) return false
    // The sample may end in the middle of a multi-byte UTF-8 character.
    for (let drop = 1; drop <= Math.min(3, bytes.length - 1); drop += 1) {
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytes.length - drop))
        return true
      } catch {
        // try a shorter prefix
      }
    }
    return false
  }
}

/**
 * Inspect a CSV/TSV byte sample. DuckDB's CSV reader supports UTF-8, UTF-16LE
 * (via encoding='utf-16') and Latin-1. UTF-16BE/UTF-32 are rejected with a
 * clear message because the pinned DuckDB build does not decode them reliably.
 */
export function detectCsvEncodingFromSample(
  bytes: Uint8Array,
  truncatedSample = false,
): {
  encoding: TextEncoding
  warning: string | null
} {
  if (startsWith(bytes, [0xff, 0xfe, 0x00, 0x00]) || startsWith(bytes, [0x00, 0x00, 0xfe, 0xff])) {
    throw new StorageError(
      'unsupported',
      'UTF-32 CSV/TSV files are not supported. Convert the file to UTF-8 and try again.',
    )
  }
  if (startsWith(bytes, [0xfe, 0xff])) {
    throw new StorageError(
      'unsupported',
      'UTF-16BE CSV/TSV files are not reliably supported. Convert the file to UTF-8 or UTF-16LE and try again.',
    )
  }
  if (startsWith(bytes, [0xff, 0xfe])) {
    return {
      encoding: 'utf-16',
      warning: 'CSV/TSV was decoded as UTF-16LE based on its byte-order mark.',
    }
  }
  if (startsWith(bytes, [0xef, 0xbb, 0xbf])) {
    return { encoding: 'utf-8', warning: null }
  }
  if (isUtf8(bytes, truncatedSample)) return { encoding: 'utf-8', warning: null }
  if (hasNulByte(bytes)) {
    throw new StorageError(
      'unsupported',
      'This CSV/TSV file is not valid UTF-8 and has no supported byte-order mark. Convert it to UTF-8 and try again.',
    )
  }
  return {
    encoding: 'latin-1',
    warning: 'CSV/TSV was decoded as Latin-1 because the file is not valid UTF-8.',
  }
}

export function validateJsonEncodingSample(bytes: Uint8Array, truncatedSample = false): void {
  if (
    startsWith(bytes, [0xff, 0xfe]) ||
    startsWith(bytes, [0xfe, 0xff]) ||
    startsWith(bytes, [0x00, 0x00, 0xfe, 0xff]) ||
    startsWith(bytes, [0xef, 0xbb, 0xbf])
  ) {
    // UTF-8 BOM is accepted by DuckDB's JSON reader; UTF-16/32 JSON is not.
    if (startsWith(bytes, [0xef, 0xbb, 0xbf])) return
    throw new StorageError(
      'unsupported',
      'JSON/NDJSON files must be UTF-8 encoded. Convert the file to UTF-8 and try again.',
    )
  }
  if (!isUtf8(bytes, truncatedSample)) {
    throw new StorageError(
      'unsupported',
      'JSON/NDJSON files must be UTF-8 encoded. Convert the file to UTF-8 and try again.',
    )
  }
}

async function readSampleFromBlob(
  blob: Blob,
  signal?: AbortSignal,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (signal?.aborted) throw abortedError()
  const end = Math.min(blob.size, SAMPLE_BYTES)
  const bytes = new Uint8Array(await blob.slice(0, end).arrayBuffer())
  if (signal?.aborted) throw abortedError()
  return { bytes, truncated: blob.size > SAMPLE_BYTES }
}

export async function detectCsvEncodingForFile(
  file: File,
  signal?: AbortSignal,
): Promise<{ encoding: TextEncoding; warning: string | null }> {
  const sample = await readSampleFromBlob(file, signal)
  return detectCsvEncodingFromSample(sample.bytes, sample.truncated)
}

export async function validateJsonEncodingForFile(
  file: File,
  signal?: AbortSignal,
): Promise<void> {
  const sample = await readSampleFromBlob(file, signal)
  validateJsonEncodingSample(sample.bytes, sample.truncated)
}
