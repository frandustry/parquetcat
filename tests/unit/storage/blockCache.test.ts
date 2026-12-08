import { describe, expect, it } from 'vitest'
import { BlockCache, DEFAULT_CACHE_BLOCK_BYTES } from '../../../src/storage/blockCache.js'

function bytes(length: number, seed = 0): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (index + seed) % 251)
}

describe('BlockCache', () => {
  it('stores blocks and serves exact ranges', () => {
    const cache = new BlockCache(100, 10)
    cache.insert(0, Uint8Array.from({ length: 10 }, (_, index) => index))
    cache.insert(1, Uint8Array.from({ length: 10 }, (_, index) => 100 + index))
    const read = cache.read(5, 10)
    expect(read).not.toBeNull()
    expect([...(read ?? [])]).toEqual([5, 6, 7, 8, 9, 100, 101, 102, 103, 104])
  })

  it('reports partial coverage honestly', () => {
    const cache = new BlockCache(DEFAULT_CACHE_BLOCK_BYTES * 4)
    cache.insert(0, bytes(DEFAULT_CACHE_BLOCK_BYTES, 0))
    expect(cache.coverage(0, 1).bytes).toBe(1)
    expect(cache.coverage(0, DEFAULT_CACHE_BLOCK_BYTES + 10).bytes).toBe(
      DEFAULT_CACHE_BLOCK_BYTES,
    )
    expect(cache.read(DEFAULT_CACHE_BLOCK_BYTES, 1)).toBeNull()
  })

  it('evicts least-recently-used unpinned blocks', () => {
    const blockSize = 10
    const cache = new BlockCache(20, blockSize)
    cache.insert(0, bytes(10, 0))
    cache.insert(1, bytes(10, 1))
    cache.read(0, 1) // block 0 becomes most recently used
    cache.insert(2, bytes(10, 2))
    expect(cache.hasBlock(1)).toBe(false)
    expect(cache.hasBlock(0)).toBe(true)
    expect(cache.hasBlock(2)).toBe(true)
  })

  it('keeps pinned and pending-pinned blocks, permitting temporary overage', () => {
    const cache = new BlockCache(10, 10)
    cache.pin([1])
    cache.insert(0, bytes(10, 0))
    cache.pin([0])
    cache.insert(1, bytes(10, 1))
    expect(cache.hasBlock(0)).toBe(true)
    expect(cache.hasBlock(1)).toBe(true)
    expect(cache.bytes).toBeGreaterThan(cache.maxBytes)
    cache.unpin([0, 1])
    cache.insert(2, bytes(10, 2))
    expect(cache.hasBlock(2)).toBe(true)
    expect(cache.bytes).toBe(10)
  })

  it('does not overwrite an existing block', () => {
    const cache = new BlockCache(100, 10)
    cache.insert(0, Uint8Array.of(1, 2, 3))
    cache.insert(0, Uint8Array.of(9, 9, 9))
    expect(cache.read(0, 3)?.[0]).toBe(1)
  })
})
