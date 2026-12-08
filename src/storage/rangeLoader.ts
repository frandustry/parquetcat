import type { BlockCache } from './blockCache.js'
import type { RandomAccessFile, StorageTelemetry } from './types.js'
import { StorageError } from './types.js'
import { isAbortError } from '../utils/errors.js'

interface Waiter {
  blocks: readonly number[]
  signal: AbortSignal | undefined
  resolve: () => void
  reject: (error: unknown) => void
  settled: boolean
  onAbort?: () => void
}

interface ActiveJob {
  blocks: readonly number[]
  start: number
  end: number
  controller: AbortController
  settled: boolean
}

export interface RangeLoaderOptions {
  source: RandomAccessFile
  cache: BlockCache
  maxConcurrentRequests: number
  coalesceWindowMs: number
  maxMergedRequestBytes: number
  telemetry?: StorageTelemetry | undefined
}

/**
 * Loads missing cache blocks, batching adjacent blocks into single range
 * requests, deduplicating shared work and aborting requests nobody waits for.
 */
export class RangeLoader {
  private readonly source: RandomAccessFile
  private readonly cache: BlockCache
  private readonly maxConcurrentRequests: number
  private readonly coalesceWindowMs: number
  private readonly maxMergedRequestBytes: number
  private readonly telemetry: StorageTelemetry | undefined
  private readonly waiters = new Set<Waiter>()
  private readonly pending = new Set<number>()
  private readonly activeJobs = new Set<ActiveJob>()
  private readonly activeByBlock = new Map<number, ActiveJob>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private closed = false

  constructor(options: RangeLoaderOptions) {
    this.source = options.source
    this.cache = options.cache
    this.maxConcurrentRequests = Math.max(1, options.maxConcurrentRequests)
    this.coalesceWindowMs = Math.max(0, options.coalesceWindowMs)
    this.maxMergedRequestBytes = Math.max(1, options.maxMergedRequestBytes)
    this.telemetry = options.telemetry
  }

  ensureBlocks(blocks: readonly number[], signal?: AbortSignal): Promise<void> {
    if (this.closed) {
      return Promise.reject(new StorageError('closed', 'This file has been closed.'))
    }
    if (signal?.aborted) {
      return Promise.reject(new StorageError('aborted', 'The read was cancelled.'))
    }
    const needed = [...new Set(blocks)].filter(index => !this.cacheHasBlock(index))
    if (needed.length === 0) return Promise.resolve()

    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        blocks: needed,
        signal,
        resolve,
        reject,
        settled: false,
      }
      if (signal) {
        waiter.onAbort = () => {
          this.settleWaiter(
            waiter,
            new StorageError('aborted', 'The read was cancelled.', { cause: signal.reason }),
          )
        }
        signal.addEventListener('abort', waiter.onAbort, { once: true })
      }
      this.waiters.add(waiter)
      for (const index of needed) {
        if (!this.activeByBlock.has(index)) this.pending.add(index)
      }
      this.schedulePump()
    })
  }

  close(): void {
    this.closed = true
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    for (const waiter of [...this.waiters]) {
      this.settleWaiter(waiter, new StorageError('closed', 'This file has been closed.'))
    }
    for (const job of [...this.activeJobs]) {
      job.settled = true
      job.controller.abort(new DOMException('File closed', 'AbortError'))
    }
    this.activeJobs.clear()
    this.activeByBlock.clear()
    this.pending.clear()
  }

  private cacheHasBlock(index: number): boolean {
    return this.cache.hasBlock(index)
  }

  private schedulePump(): void {
    if (this.closed || this.timer !== null) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.pump()
    }, this.coalesceWindowMs)
  }

  private pump(): void {
    if (this.closed) return

    for (const waiter of [...this.waiters]) {
      if (waiter.settled) continue
      if (waiter.signal?.aborted) {
        this.settleWaiter(waiter, new StorageError('aborted', 'The read was cancelled.'))
        continue
      }
      const missing = waiter.blocks.filter(index => !this.cacheHasBlock(index))
      if (missing.length === 0) {
        this.settleWaiter(waiter, null)
        continue
      }
      const active = this.activeByBlock
      for (const index of missing) {
        if (!active.has(index)) this.pending.add(index)
      }
    }

    if (this.waiters.size === 0) {
      this.pending.clear()
      return
    }

    const needed = new Set<number>()
    for (const waiter of this.waiters) {
      for (const index of waiter.blocks) {
        if (!this.cacheHasBlock(index)) needed.add(index)
      }
    }
    for (const index of [...this.pending]) {
      if (!needed.has(index)) this.pending.delete(index)
    }

    while (this.pending.size > 0 && this.activeJobs.size < this.maxConcurrentRequests) {
      const first = Math.min(...this.pending)
      const blocks = [first]
      this.pending.delete(first)
      let bytes = this.cache.blockSize
      let next = first + 1
      while (
        this.pending.has(next) &&
        bytes + this.cache.blockSize <= this.maxMergedRequestBytes
      ) {
        this.pending.delete(next)
        blocks.push(next)
        bytes += this.cache.blockSize
        next += 1
      }
      this.startJob(blocks)
    }

    if (this.waiters.size === 0) this.pending.clear()
  }

  private startJob(blocks: readonly number[]): void {
    const first = blocks[0]
    const last = blocks[blocks.length - 1]
    if (first === undefined || last === undefined) return
    const start = this.cache.blockStart(first)
    const end = this.cache.blockEnd(last, this.source.size)
    const controller = new AbortController()
    const job: ActiveJob = { blocks, start, end, controller, settled: false }
    this.activeJobs.add(job)
    for (const index of blocks) this.activeByBlock.set(index, job)

    const interested = [...this.waiters].filter(waiter =>
      waiter.blocks.some(index => blocks.includes(index)),
    ).length
    this.telemetry?.onCoalesce?.({
      kind: 'coalesce',
      requests: interested,
      blocks: blocks.length,
      bytes: end - start,
    })

    this.source.read(start, end - start, controller.signal).then(
      data => this.completeJob(job, data),
      error => this.failJob(job, error),
    )
  }

  private completeJob(job: ActiveJob, data: Uint8Array): void {
    if (job.settled || this.closed) return
    const expected = job.end - job.start
    if (data.length !== expected) {
      this.failJob(
        job,
        new StorageError(
          'invalid-range-response',
          `The data source returned ${data.length} bytes for a ${expected}-byte range.`,
        ),
      )
      return
    }
    this.finishJob(job)
    let offset = 0
    for (const index of job.blocks) {
      const blockStart = this.cache.blockStart(index)
      const blockEnd = this.cache.blockEnd(index, this.source.size)
      const length = blockEnd - blockStart
      this.cache.insert(index, data.slice(offset, offset + length))
      offset += length
    }
    this.pump()
  }

  private failJob(job: ActiveJob, error: unknown): void {
    if (job.settled || this.closed) return
    this.finishJob(job)
    const storageError =
      error instanceof StorageError
        ? error
        : isAbortError(error)
          ? new StorageError('aborted', 'The read was cancelled.', { cause: error })
          : new StorageError('network', 'A byte-range request failed.', { cause: error })
    for (const waiter of [...this.waiters]) {
      if (waiter.blocks.some(index => job.blocks.includes(index))) {
        this.settleWaiter(waiter, storageError)
      }
    }
    this.pump()
  }

  private finishJob(job: ActiveJob): void {
    if (job.settled) return
    job.settled = true
    this.activeJobs.delete(job)
    for (const index of job.blocks) this.activeByBlock.delete(index)
  }

  private settleWaiter(waiter: Waiter, error: StorageError | null): void {
    if (waiter.settled) return
    waiter.settled = true
    this.waiters.delete(waiter)
    if (waiter.signal && waiter.onAbort) {
      waiter.signal.removeEventListener('abort', waiter.onAbort)
    }
    if (error) waiter.reject(error)
    else waiter.resolve()
    this.abortUnusedJobs()
    if (this.waiters.size > 0 && this.pending.size > 0) this.schedulePump()
  }

  private abortUnusedJobs(): void {
    for (const job of [...this.activeJobs]) {
      const stillNeeded = [...this.waiters].some(waiter =>
        waiter.blocks.some(index => job.blocks.includes(index)),
      )
      if (!stillNeeded) {
        job.settled = true
        this.activeJobs.delete(job)
        for (const index of job.blocks) this.activeByBlock.delete(index)
        job.controller.abort(new DOMException('No readers remaining', 'AbortError'))
      }
    }
  }
}
