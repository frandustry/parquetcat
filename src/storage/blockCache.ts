import type { ValidatedRange } from './types.js'

export const DEFAULT_CACHE_BLOCK_BYTES = 64 * 1024

interface BlockEntry {
  data: Uint8Array
  lastUsed: number
}

export interface CacheCoverage {
  bytes: number
  blocks: number
}

/**
 * Bounded block cache with LRU eviction.
 *
 * All cached blocks are aligned to `blockSize`. Pinned blocks are retained even
 * when the byte budget is exceeded; pins are held only for the duration of an
 * active read and bound temporary overage to the in-flight preview.
 */
export class BlockCache {
  readonly blockSize: number
  readonly maxBytes: number
  private blocks = new Map<number, BlockEntry>()
  private pins = new Map<number, number>()
  private totalBytes = 0
  private clock = 0

  constructor(maxBytes: number, blockSize = DEFAULT_CACHE_BLOCK_BYTES) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
      throw new Error('Cache size must be a positive integer.')
    }
    if (!Number.isSafeInteger(blockSize) || blockSize <= 0) {
      throw new Error('Block size must be a positive integer.')
    }
    this.maxBytes = maxBytes
    this.blockSize = blockSize
  }

  get bytes(): number {
    return this.totalBytes
  }

  get blockCount(): number {
    return this.blocks.size
  }

  blockRange(start: number, endExclusive: number): { first: number; last: number } {
    if (endExclusive <= start) return { first: 0, last: -1 }
    return {
      first: Math.floor(start / this.blockSize),
      last: Math.floor((endExclusive - 1) / this.blockSize),
    }
  }

  blockIndices(range: ValidatedRange, size: number): number[] {
    const { first, last } = this.blockRange(range.start, range.endExclusive)
    const indices: number[] = []
    for (let index = first; index <= last; index += 1) {
      if (this.blockStart(index) < size) indices.push(index)
    }
    return indices
  }

  blockStart(index: number): number {
    return index * this.blockSize
  }

  blockEnd(index: number, size: number): number {
    return Math.min(size, this.blockStart(index) + this.blockSize)
  }

  missingBlocks(indices: readonly number[]): number[] {
    return indices.filter(index => !this.blocks.has(index))
  }

  hasBlock(index: number): boolean {
    return this.blocks.has(index)
  }

  coverage(offset: number, length: number): CacheCoverage {
    if (length <= 0) return { bytes: 0, blocks: 0 }
    const { first, last } = this.blockRange(offset, offset + length)
    let bytes = 0
    let blocks = 0
    for (let index = first; index <= last; index += 1) {
      const entry = this.blocks.get(index)
      if (!entry) continue
      blocks += 1
      const blockStart = this.blockStart(index)
      const overlapStart = Math.max(offset, blockStart)
      const overlapEnd = Math.min(offset + length, blockStart + entry.data.length)
      if (overlapEnd > overlapStart) bytes += overlapEnd - overlapStart
    }
    return { bytes, blocks }
  }

  /** Read a range when every covering block is cached. Returns a fresh copy. */
  read(offset: number, length: number): Uint8Array | null {
    if (length === 0) return new Uint8Array(0)
    const { first, last } = this.blockRange(offset, offset + length)
    for (let index = first; index <= last; index += 1) {
      if (!this.blocks.has(index)) return null
    }
    const output = new Uint8Array(length)
    const end = offset + length
    for (let index = first; index <= last; index += 1) {
      const entry = this.blocks.get(index)
      if (!entry) return null
      entry.lastUsed = ++this.clock
      const blockStart = this.blockStart(index)
      const copyStart = Math.max(offset, blockStart)
      const copyEnd = Math.min(end, blockStart + entry.data.length)
      if (copyEnd <= copyStart) continue
      output.set(entry.data.subarray(copyStart - blockStart, copyEnd - blockStart), copyStart - offset)
    }
    return output
  }

  insert(index: number, data: Uint8Array): void {
    if (data.length === 0) return
    if (this.blocks.has(index)) return
    this.blocks.set(index, { data, lastUsed: ++this.clock })
    this.totalBytes += data.length
    this.evict()
  }

  pin(indices: readonly number[]): void {
    for (const index of indices) {
      const count = this.pins.get(index) ?? 0
      this.pins.set(index, count + 1)
      const entry = this.blocks.get(index)
      if (entry) entry.lastUsed = ++this.clock
    }
  }

  unpin(indices: readonly number[]): void {
    for (const index of indices) {
      const count = this.pins.get(index) ?? 0
      if (count <= 1) this.pins.delete(index)
      else this.pins.set(index, count - 1)
    }
  }

  clear(): void {
    this.blocks.clear()
    this.totalBytes = 0
  }

  private evict(): void {
    if (this.totalBytes <= this.maxBytes) return
    const candidates = [...this.blocks.entries()]
      .filter(([index]) => (this.pins.get(index) ?? 0) === 0)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed)
    for (const [index, entry] of candidates) {
      if (this.totalBytes <= this.maxBytes) break
      this.blocks.delete(index)
      this.totalBytes -= entry.data.length
    }
  }
}
