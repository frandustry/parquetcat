import type { AsyncBuffer } from 'hyparquet'
import type { RandomAccessFile } from './types.js'
import { StorageError } from './types.js'

function exactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    const buffer = bytes.buffer
    if (buffer instanceof ArrayBuffer) return buffer
  }
  return bytes.slice().buffer
}

export interface AsyncBufferLimits {
  /** Maximum logical bytes hyparquet may request through this buffer. */
  maxBytes: number
  signal?: AbortSignal | undefined
  onBytes?: ((bytes: number) => void) | undefined
}

/**
 * Adapts a RandomAccessFile to hyparquet's AsyncBuffer. A byte budget prevents
 * a malformed file or extreme preview from asking for unbounded data.
 */
export function randomAccessAsyncBuffer(
  file: RandomAccessFile,
  limits: AsyncBufferLimits,
): AsyncBuffer {
  let requested = 0
  return {
    byteLength: file.size,
    async slice(start: number, end?: number): Promise<ArrayBuffer> {
      if (!Number.isSafeInteger(start) || start < 0 || start > file.size) {
        throw new StorageError('invalid-argument', 'Invalid parquet byte slice.')
      }
      const stop = end === undefined ? file.size : end
      if (!Number.isSafeInteger(stop) || stop < start || stop > file.size) {
        throw new StorageError('invalid-argument', 'Invalid parquet byte slice.')
      }
      const length = stop - start
      requested += length
      if (requested > limits.maxBytes) {
        throw new StorageError(
          'invalid-range-response',
          `ParquetCat stopped reading because the operation exceeded its ${limits.maxBytes}-byte safety budget.`,
        )
      }
      limits.onBytes?.(length)
      const bytes = await file.read(start, length, limits.signal)
      return exactArrayBuffer(bytes)
    },
  }
}
