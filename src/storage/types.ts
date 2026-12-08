/**
 * A read-only, random-access byte source. Modelled after POSIX pread():
 * reads are absolute, independent and never move a file cursor.
 */
export interface RandomAccessFile {
  readonly name: string
  readonly size: number
  read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array>
  close(): Promise<void>
}

export type StorageErrorCode =
  | 'auth-required'
  | 'permission-denied'
  | 'not-found'
  | 'range-not-satisfiable'
  | 'unexpected-full-response'
  | 'invalid-range-response'
  | 'file-changed'
  | 'rate-limited'
  | 'network'
  | 'timeout'
  | 'server'
  | 'invalid-argument'
  | 'invalid-parquet'
  | 'resource-limit'
  | 'unsupported'
  | 'closed'
  | 'aborted'
  | 'unknown'

export class StorageError extends Error {
  readonly code: StorageErrorCode
  readonly status: number | null
  readonly retryable: boolean
  readonly detail?: string

  constructor(
    code: StorageErrorCode,
    message: string,
    options: {
      status?: number | null | undefined
      retryable?: boolean | undefined
      detail?: string | undefined
      cause?: unknown
    } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'StorageError'
    this.code = code
    this.status = options.status ?? null
    this.retryable = options.retryable ?? false
    if (options.detail !== undefined) this.detail = options.detail
  }
}

export function isAuthError(error: unknown): error is StorageError {
  return error instanceof StorageError && error.code === 'auth-required'
}

export interface RangeRequest {
  offset: number
  length: number
}

export interface HttpAttemptEvent {
  kind: 'http-attempt'
  offset: number
  length: number
  attempt: number
  /** HTTP status, or null when the request failed before a response. */
  status: number | null
  receivedBytes: number
  durationMs: number
  outcome: 'success' | 'error' | 'aborted'
  errorCode?: StorageErrorCode
  /** Whether a Content-Range header was readable (CORS can hide it). */
  contentRangePresent?: boolean
  /** Whether a readable Content-Range was parsed and validated. */
  contentRangeValidated?: boolean
}

export interface CacheReadEvent {
  kind: 'cache-read'
  offset: number
  length: number
  hit: 'full' | 'partial' | 'miss'
  bytesFromCache: number
  durationMs: number
}

export interface CacheStateEvent {
  kind: 'cache-state'
  bytes: number
  blocks: number
  maxBytes: number
}

export interface CoalesceEvent {
  kind: 'coalesce'
  requests: number
  blocks: number
  bytes: number
}

export interface StorageTelemetry {
  onHttpAttempt?: (event: HttpAttemptEvent) => void
  onCacheRead?: (event: CacheReadEvent) => void
  onCacheState?: (event: CacheStateEvent) => void
  onCoalesce?: (event: CoalesceEvent) => void
}

export interface ValidatedRange {
  start: number
  endExclusive: number
}

export function validateRange(size: number, offset: number, length: number): ValidatedRange {
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new StorageError('invalid-argument', 'The requested byte offset is invalid.')
  }
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new StorageError('invalid-argument', 'The requested byte length is invalid.')
  }
  const endExclusive = offset + length
  if (!Number.isSafeInteger(endExclusive) || endExclusive > size) {
    throw new StorageError(
      'invalid-argument',
      `Requested bytes ${offset}–${endExclusive} are outside the file (${size} bytes).`,
    )
  }
  return { start: offset, endExclusive }
}

/** Base class that enforces closed-file semantics and validates ranges. */
export abstract class BaseRandomAccessFile implements RandomAccessFile {
  abstract readonly name: string
  abstract readonly size: number
  protected closed = false

  protected assertOpen(): void {
    if (this.closed) {
      throw new StorageError('closed', 'This file has been closed.')
    }
  }

  protected validate(offset: number, length: number): ValidatedRange {
    this.assertOpen()
    return validateRange(this.size, offset, length)
  }

  async close(): Promise<void> {
    this.closed = true
  }

  abstract read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array>
}
