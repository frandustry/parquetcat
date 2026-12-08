import { StorageError, type RandomAccessFile } from '../../storage/types.js'
import type { SerializedError } from './types.js'

export interface ParquetFooterInfo {
  metadataLength: number
  fileSize: number
}

/**
 * Read only the parquet header magic and footer length. This happens before
 * hyparquet parses the Thrift footer, so absurd metadata lengths are rejected
 * without allocating.
 */
export async function readParquetFooterInfo(
  file: RandomAccessFile,
  limits: { maxMetadataBytes: number },
  signal?: AbortSignal,
): Promise<ParquetFooterInfo> {
  if (file.size < 12) {
    throw new StorageError(
      'invalid-parquet',
      'This file is too small to be a valid Parquet file.',
      { detail: `The file is ${file.size} bytes; a Parquet file needs at least 12 bytes.` },
    )
  }

  const [header, footer] = await Promise.all([
    file.read(0, 4, signal),
    file.read(file.size - 8, 8, signal),
  ])

  const headerMagic = new TextDecoder().decode(header)
  if (headerMagic !== 'PAR1') {
    throw new StorageError(
      'invalid-parquet',
      'This file is not a valid Parquet file (the header magic is missing).',
    )
  }

  const footerMagic = new TextDecoder().decode(footer.subarray(4, 8))
  if (footerMagic === 'PARE') {
    throw new StorageError(
      'unsupported',
      'This Parquet file is encrypted. ParquetCat does not support encrypted Parquet files.',
    )
  }
  if (footerMagic !== 'PAR1') {
    throw new StorageError(
      'invalid-parquet',
      'This file is not a valid Parquet file (the footer magic is missing). It may be truncated.',
    )
  }

  const metadataLength = new DataView(
    footer.buffer,
    footer.byteOffset,
    4,
  ).getUint32(0, true)

  if (metadataLength === 0) {
    throw new StorageError('invalid-parquet', 'The Parquet footer is empty or malformed.')
  }
  if (metadataLength > limits.maxMetadataBytes) {
    throw new StorageError(
      'resource-limit',
      `The Parquet footer is ${metadataLength} bytes, above the ${limits.maxMetadataBytes}-byte safety limit.`,
    )
  }
  if (metadataLength > file.size - 12) {
    throw new StorageError(
      'invalid-parquet',
      'The Parquet footer length is larger than the file. The file may be truncated or malformed.',
    )
  }

  return { metadataLength, fileSize: file.size }
}

export function serializeParquetError(error: unknown, fallbackCode = 'parquet-error'): SerializedError {
  if (error instanceof StorageError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.detail ? { detail: error.detail } : {}),
    }
  }
  if (error instanceof Error) {
    return {
      code: fallbackCode,
      message: friendlyParquetMessage(error.message),
    }
  }
  return { code: fallbackCode, message: 'The Parquet operation failed.' }
}

function friendlyParquetMessage(message: string): string {
  if (/unsupported compression codec/i.test(message)) {
    return 'This file uses a compression codec that ParquetCat cannot decode in this browser.'
  }
  if (/magic/i.test(message)) {
    return 'This file does not have valid Parquet magic bytes. It may be malformed.'
  }
  if (/truncated|unexpected end|buffer/i.test(message)) {
    return 'The Parquet data ended unexpectedly. The file may be truncated or malformed.'
  }
  if (/thrift/i.test(message)) {
    return 'The Parquet metadata could not be decoded. The file may be malformed.'
  }
  return message.slice(0, 500)
}
