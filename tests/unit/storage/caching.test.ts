import { describe, expect, it } from 'vitest'
import { CachingRandomAccessFile } from '../../../src/storage/caching.js'
import { StorageError, type RandomAccessFile } from '../../../src/storage/types.js'
import type { StorageTelemetry, CoalesceEvent } from '../../../src/storage/types.js'

class FakeFile implements RandomAccessFile {
  readonly name = 'fake.parquet'
  readonly size: number
  readonly data: Uint8Array
  calls: Array<{ offset: number; length: number }> = []
  delayMs: number
  failWith: Error | null
  active = 0
  maxActive = 0

  constructor(size: number, options: { delayMs?: number; failWith?: Error } = {}) {
    this.size = size
    this.data = Uint8Array.from({ length: size }, (_, index) => index % 251)
    this.delayMs = options.delayMs ?? 0
    this.failWith = options.failWith ?? null
  }

  async read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    this.calls.push({ offset, length })
    this.active += 1
    this.maxActive = Math.max(this.maxActive, this.active)
    try {
      if (this.delayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, this.delayMs)
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer)
              reject(new DOMException('Aborted', 'AbortError'))
            },
            { once: true },
          )
        })
      }
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      if (this.failWith) throw this.failWith
      return this.data.slice(offset, offset + length)
    } finally {
      this.active -= 1
    }
  }

  async close(): Promise<void> {}
}

function cachingFile(source: FakeFile, overrides: Partial<ConstructorParameters<typeof CachingRandomAccessFile>[1]> = {}) {
  return new CachingRandomAccessFile(source, {
    cacheBytes: 1024 * 1024,
    readAheadBytes: 0,
    maxConcurrentRequests: 2,
    coalesceWindowMs: 3,
    maxMergedRequestBytes: 256 * 1024,
    ...overrides,
  })
}

describe('CachingRandomAccessFile', () => {
  it('serves read-ahead blocks from cache', async () => {
    const source = new FakeFile(300 * 1024)
    const file = cachingFile(source, { readAheadBytes: 128 * 1024 })
    const first = await file.read(10, 5000)
    expect(first.length).toBe(5000)
    expect(source.calls).toHaveLength(1)
    const second = await file.read(100, 100)
    expect(second.length).toBe(100)
    expect(source.calls).toHaveLength(1)
  })

  it('does not read ahead for tiny metadata reads', async () => {
    const source = new FakeFile(300 * 1024)
    const file = cachingFile(source, { readAheadBytes: 128 * 1024 })
    await file.read(0, 4)
    expect(source.calls).toHaveLength(1)
    expect(source.calls[0]?.length).toBe(64 * 1024)
  })

  it('coalesces adjacent concurrent block requests into one fetch', async () => {
    const events: CoalesceEvent[] = []
    const telemetry: StorageTelemetry = { onCoalesce: event => events.push(event) }
    const source = new FakeFile(300 * 1024)
    const file = cachingFile(source, { telemetry })
    const [a, b] = await Promise.all([file.read(0, 100), file.read(64 * 1024, 100)])
    expect(a.length).toBe(100)
    expect(b.length).toBe(100)
    expect(source.calls).toHaveLength(1)
    expect(source.calls[0]?.length).toBe(128 * 1024)
    expect(events.some(event => event.blocks === 2)).toBe(true)
  })

  it('never exceeds the configured request concurrency', async () => {
    const source = new FakeFile(2 * 1024 * 1024, { delayMs: 30 })
    const file = cachingFile(source, { maxConcurrentRequests: 2, coalesceWindowMs: 1 })
    await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        file.read(index * 200_000, 100),
      ),
    )
    expect(source.maxActive).toBeLessThanOrEqual(2)
    expect(source.calls.length).toBeGreaterThan(2)
  })

  it('deduplicates concurrent identical requests', async () => {
    const source = new FakeFile(300 * 1024, { delayMs: 20 })
    const file = cachingFile(source)
    const [a, b] = await Promise.all([file.read(200_000, 1000), file.read(200_000, 1000)])
    expect(a).toEqual(b)
    expect(source.calls).toHaveLength(1)
  })

  it('cancels an in-flight request when its only reader aborts', async () => {
    const source = new FakeFile(300 * 1024, { delayMs: 200 })
    const file = cachingFile(source)
    const controller = new AbortController()
    const read = file.read(10, 100, controller.signal)
    setTimeout(() => controller.abort(), 20)
    await expect(read).rejects.toMatchObject({ name: 'StorageError', code: 'aborted' })
  })

  it('propagates source failures without caching a partial result', async () => {
    const source = new FakeFile(300 * 1024, {
      failWith: new StorageError('server', 'boom'),
    })
    const file = cachingFile(source)
    await expect(file.read(10, 10)).rejects.toMatchObject({ code: 'server' })
    expect(source.calls).toHaveLength(1)
    source.failWith = null
    const value = await file.read(10, 10)
    expect(value.length).toBe(10)
  })

  it('reports cache hits, misses and bytes from cache', async () => {
    const events: Array<{ hit: string; bytesFromCache: number }> = []
    const source = new FakeFile(300 * 1024)
    const file = cachingFile(source, {
      telemetry: {
        onCacheRead: event =>
          events.push({ hit: event.hit, bytesFromCache: event.bytesFromCache }),
      },
    })
    await file.read(0, 100)
    await file.read(0, 100)
    expect(events[0]).toEqual({ hit: 'miss', bytesFromCache: 0 })
    expect(events[1]).toEqual({ hit: 'full', bytesFromCache: 100 })
  })

  it('closes the source and rejects future reads', async () => {
    const source = new FakeFile(300 * 1024)
    const file = cachingFile(source)
    await file.close()
    await expect(file.read(0, 10)).rejects.toMatchObject({ code: 'closed' })
  })
})
