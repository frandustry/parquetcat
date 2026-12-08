import { BaseRandomAccessFile, StorageError } from './types.js'

/**
 * Random access over a user-selected File or Blob. The browser's Blob.slice is
 * lazy; selecting a file does not read it into memory.
 */
export class LocalFile extends BaseRandomAccessFile {
  readonly name: string
  readonly size: number
  private readonly blob: Blob

  constructor(blob: Blob, name: string) {
    super()
    this.blob = blob
    this.name = name
    this.size = blob.size
  }

  override async read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    const range = this.validate(offset, length)
    if (length === 0) return new Uint8Array(0)
    if (signal?.aborted) throw new StorageError('aborted', 'The read was cancelled.')
    try {
      const buffer = await this.blob.slice(range.start, range.endExclusive).arrayBuffer()
      if (signal?.aborted) throw new StorageError('aborted', 'The read was cancelled.')
      const bytes = new Uint8Array(buffer)
      if (bytes.length !== length) {
        throw new StorageError(
          'invalid-range-response',
          `The local file returned ${bytes.length} bytes for a ${length}-byte read. It may have changed or been truncated.`,
        )
      }
      return bytes
    } catch (error) {
      if (error instanceof StorageError) throw error
      throw new StorageError('unknown', 'The local file could not be read.', { cause: error })
    }
  }
}
