import type {
  CacheReadEvent,
  CacheStateEvent,
  CoalesceEvent,
  HttpAttemptEvent,
  StorageTelemetry,
} from '../storage/types.js'

export interface RequestLogEntry {
  id: number
  at: string
  offset: number
  length: number
  attempt: number
  status: number | null
  durationMs: number
  receivedBytes: number
  outcome: 'success' | 'error' | 'aborted'
  errorCode?: string
  contentRange: 'validated' | 'missing' | 'not-applicable'
}

export interface QueryMetrics {
  status: 'idle' | 'running' | 'success' | 'error' | 'cancelled'
  durationMs: number | null
  rows: number | null
  truncated: boolean
  errorMessage: string | null
}

export interface SnapshotMetrics {
  loaded: boolean
  bytes: number
  durationMs: number | null
  kind: 'local' | 'drive-snapshot' | null
}

export interface DiagnosticsSnapshot {
  httpRequests: number
  successfulRequests: number
  failedRequests: number
  abortedRequests: number
  retries: number
  remoteBytes: number
  cacheReads: number
  cacheHits: number
  cachePartialHits: number
  cacheMisses: number
  bytesFromCache: number
  cacheBytes: number
  cacheBlocks: number
  cacheMaxBytes: number
  coalescedFetches: number
  coalescedBlocks: number
  queryCount: number
  query: QueryMetrics
  snapshot: SnapshotMetrics
  recentRequests: readonly RequestLogEntry[]
}

const EMPTY_QUERY: QueryMetrics = {
  status: 'idle',
  durationMs: null,
  rows: null,
  truncated: false,
  errorMessage: null,
}

const EMPTY_SNAPSHOT: SnapshotMetrics = {
  loaded: false,
  bytes: 0,
  durationMs: null,
  kind: null,
}

/**
 * Application-observed storage and query metrics. Every value is measured
 * locally. Nothing here is an estimate, projection or "savings" figure.
 */
export class DiagnosticsStore implements StorageTelemetry {
  private listeners = new Set<() => void>()
  private log: RequestLogEntry[] = []
  private nextLogId = 1
  private httpRequests = 0
  private successfulRequests = 0
  private failedRequests = 0
  private abortedRequests = 0
  private retries = 0
  private remoteBytes = 0
  private cacheReads = 0
  private cacheHits = 0
  private cachePartialHits = 0
  private cacheMisses = 0
  private bytesFromCache = 0
  private cacheBytes = 0
  private cacheBlocks = 0
  private cacheMaxBytes = 0
  private coalescedFetches = 0
  private coalescedBlocks = 0
  private queryCount = 0
  private query: QueryMetrics = { ...EMPTY_QUERY }
  private snapshotMetrics: SnapshotMetrics = { ...EMPTY_SNAPSHOT }
  private snapshot: DiagnosticsSnapshot
  private notifyTimer: ReturnType<typeof setTimeout> | null = null
  private readonly now: () => string

  constructor(options: { now?: (() => Date) | undefined } = {}) {
    this.now = () =>
      options.now ? options.now().toISOString() : new Date().toISOString()
    this.snapshot = this.buildSnapshot()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): DiagnosticsSnapshot => this.snapshot

  onHttpAttempt = (event: HttpAttemptEvent): void => {
    this.httpRequests += 1
    if (event.outcome === 'success') this.successfulRequests += 1
    else if (event.outcome === 'error') this.failedRequests += 1
    else this.abortedRequests += 1
    if (event.attempt > 1) this.retries += 1
    this.remoteBytes += event.receivedBytes
    const contentRange =
      event.contentRangeValidated === true
        ? 'validated'
        : event.contentRangePresent === false
          ? 'missing'
          : 'not-applicable'
    this.log.unshift({
      id: this.nextLogId++,
      at: this.now(),
      offset: event.offset,
      length: event.length,
      attempt: event.attempt,
      status: event.status,
      durationMs: event.durationMs,
      receivedBytes: event.receivedBytes,
      outcome: event.outcome,
      ...(event.errorCode ? { errorCode: event.errorCode } : {}),
      contentRange,
    })
    if (this.log.length > 100) this.log.length = 100
    this.scheduleNotify()
  }

  onCacheRead = (event: CacheReadEvent): void => {
    this.cacheReads += 1
    if (event.hit === 'full') this.cacheHits += 1
    else if (event.hit === 'partial') this.cachePartialHits += 1
    else this.cacheMisses += 1
    this.bytesFromCache += event.bytesFromCache
    this.scheduleNotify()
  }

  onCacheState = (event: CacheStateEvent): void => {
    this.cacheBytes = event.bytes
    this.cacheBlocks = event.blocks
    this.cacheMaxBytes = event.maxBytes
    this.scheduleNotify()
  }

  onCoalesce = (event: CoalesceEvent): void => {
    if (event.requests > 1 || event.blocks > 1) {
      this.coalescedFetches += 1
      this.coalescedBlocks += event.blocks
    }
    this.scheduleNotify()
  }

  beginQuery(): void {
    this.query = {
      status: 'running',
      durationMs: null,
      rows: null,
      truncated: false,
      errorMessage: null,
    }
    this.notifyNow()
  }

  finishQuery(result: {
    status: 'success' | 'error' | 'cancelled'
    durationMs: number
    rows?: number
    truncated?: boolean
    errorMessage?: string
  }): void {
    this.queryCount += 1
    this.query = {
      status: result.status,
      durationMs: result.durationMs,
      rows: result.rows ?? null,
      truncated: result.truncated ?? false,
      errorMessage: result.errorMessage ?? null,
    }
    this.notifyNow()
  }

  recordSnapshot(metrics: SnapshotMetrics): void {
    this.snapshotMetrics = { ...metrics }
    this.notifyNow()
  }

  reset(): void {
    this.httpRequests = 0
    this.successfulRequests = 0
    this.failedRequests = 0
    this.abortedRequests = 0
    this.retries = 0
    this.remoteBytes = 0
    this.cacheReads = 0
    this.cacheHits = 0
    this.cachePartialHits = 0
    this.cacheMisses = 0
    this.bytesFromCache = 0
    this.coalescedFetches = 0
    this.coalescedBlocks = 0
    this.log = []
    this.queryCount = 0
    this.query = { ...EMPTY_QUERY }
    this.snapshotMetrics = { ...EMPTY_SNAPSHOT }
    this.notifyNow()
  }

  /** Force a snapshot rebuild; useful for tests and tab activation. */
  flush(): void {
    this.notifyNow()
  }

  private buildSnapshot(): DiagnosticsSnapshot {
    return {
      httpRequests: this.httpRequests,
      successfulRequests: this.successfulRequests,
      failedRequests: this.failedRequests,
      abortedRequests: this.abortedRequests,
      retries: this.retries,
      remoteBytes: this.remoteBytes,
      cacheReads: this.cacheReads,
      cacheHits: this.cacheHits,
      cachePartialHits: this.cachePartialHits,
      cacheMisses: this.cacheMisses,
      bytesFromCache: this.bytesFromCache,
      cacheBytes: this.cacheBytes,
      cacheBlocks: this.cacheBlocks,
      cacheMaxBytes: this.cacheMaxBytes,
      coalescedFetches: this.coalescedFetches,
      coalescedBlocks: this.coalescedBlocks,
      queryCount: this.queryCount,
      query: { ...this.query },
      snapshot: { ...this.snapshotMetrics },
      recentRequests: [...this.log],
    }
  }

  private scheduleNotify(): void {
    if (this.notifyTimer !== null) return
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null
      this.refresh()
    }, 100)
  }

  private notifyNow(): void {
    if (this.notifyTimer !== null) {
      clearTimeout(this.notifyTimer)
      this.notifyTimer = null
    }
    this.refresh()
  }

  private refresh(): void {
    this.snapshot = this.buildSnapshot()
    for (const listener of this.listeners) listener()
  }
}
