import { BlockCache } from './blockCache.js'
import { RangeLoader } from './rangeLoader.js'
import {
  BaseRandomAccessFile,
  type RandomAccessFile,
  type StorageTelemetry,
} from './types.js'

export interface CachingFileOptions {
  cacheBytes: number
  readAheadBytes: number
  maxConcurrentRequests: number
  coalesceWindowMs: number
  maxMergedRequestBytes: number
  telemetry?: StorageTelemetry | undefined
  now?: (() => number) | undefined
}

/**
 * Adds a bounded block cache, read-ahead, request deduplication/coalescing and
 * cancellation to any RandomAccessFile. The wrapped file is never modified.
 */
export class CachingRandomAccessFile extends BaseRandomAccessFile {
  readonly name: string
  readonly size: number
  private readonly source: RandomAccessFile
  private readonly cache: BlockCache
  private readonly loader: RangeLoader
  private readonly readAheadBytes: number
  private readonly telemetry: StorageTelemetry | undefined
  private readonly now: () => number
  private closedInternally = false

  constructor(source: RandomAccessFile, options: CachingFileOptions) {
    super()
    this.source = source
    this.name = source.name
    this.size = source.size
    this.cache = new BlockCache(options.cacheBytes)
    this.readAheadBytes = Math.max(0, options.readAheadBytes)
    this.telemetry = options.telemetry
    this.now = options.now ?? (() => performance.now())
    this.loader = new RangeLoader({
      source,
      cache: this.cache,
      maxConcurrentRequests: options.maxConcurrentRequests,
      coalesceWindowMs: options.coalesceWindowMs,
      maxMergedRequestBytes: options.maxMergedRequestBytes,
      telemetry: options.telemetry,
    })
  }

  get cacheBytes(): number {
    return this.cache.bytes
  }

  get cacheBlocks(): number {
    return this.cache.blockCount
  }

  override async read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    const range = this.validate(offset, length)
    if (length === 0) return new Uint8Array(0)
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const startedAt = this.now()

    // Tiny metadata reads (magic bytes, footer lengths) must not trigger a
    // large read-ahead that could fetch most of a small file.
    const readAhead = length >= 4096 ? this.readAheadBytes : 0
    const loadEnd = Math.min(this.size, range.endExclusive + readAhead)
    const loadRange = { start: range.start, endExclusive: loadEnd }
    const blockIndices = this.cache.blockIndices(loadRange, this.size)
    const coverageBefore = this.cache.coverage(range.start, length)
    const hit: 'full' | 'partial' | 'miss' =
      coverageBefore.bytes === length ? 'full' : coverageBefore.bytes > 0 ? 'partial' : 'miss'

    this.cache.pin(blockIndices)
    try {
      await this.loader.ensureBlocks(blockIndices, signal)
      const data = this.cache.read(range.start, length)
      if (!data) {
        throw new Error('A completed read was missing from the cache.')
      }
      this.telemetry?.onCacheRead?.({
        kind: 'cache-read',
        offset,
        length,
        hit,
        bytesFromCache: coverageBefore.bytes,
        durationMs: this.now() - startedAt,
      })
      return data
    } finally {
      this.cache.unpin(blockIndices)
      this.emitCacheState()
    }
  }

  override async close(): Promise<void> {
    if (this.closedInternally) return
    this.closedInternally = true
    this.closed = true
    this.loader.close()
    this.cache.clear()
    this.emitCacheState()
    await this.source.close()
  }

  private emitCacheState(): void {
    this.telemetry?.onCacheState?.({
      kind: 'cache-state',
      bytes: this.cache.bytes,
      blocks: this.cache.blockCount,
      maxBytes: this.cache.maxBytes,
    })
  }
}
