import { jitterDelay, parseRetryAfter, sleep as defaultSleep, withTimeout } from '../utils/async.js'
import { isAbortError } from '../utils/errors.js'
import {
  BaseRandomAccessFile,
  StorageError,
  type StorageTelemetry,
} from './types.js'

export interface HttpFileIdentity {
  version?: string
  md5Checksum?: string
  etag?: string
}

export interface HttpRangeFileOptions {
  url: string
  name: string
  size: number
  /**
   * Called for every attempt so a fresh OAuth token can be supplied. The
   * returned headers are never logged or persisted.
   */
  headers?: () => Promise<Record<string, string>> | Record<string, string>
  telemetry?: StorageTelemetry | undefined
  fetchImpl?: typeof fetch | undefined
  maxAttempts?: number | undefined
  requestTimeoutMs?: number | undefined
  retryBaseDelayMs?: number | undefined
  retryMaxDelayMs?: number | undefined
  maxResponseBytes?: number | undefined
  /**
   * Only intended for servers explicitly probed and known to ignore Range when
   * a single request covers the entire file. Partial reads never accept 200.
   */
  allowFullFileResponse?: boolean | undefined
  identity?: HttpFileIdentity | undefined
  random?: (() => number) | undefined
  sleep?: ((milliseconds: number, signal?: AbortSignal) => Promise<void>) | undefined
  now?: (() => number) | undefined
}

export interface ContentRange {
  start: number
  end: number
  total: number
}

export function parseContentRange(value: string): ContentRange | null {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(value.trim())
  if (!match) return null
  const start = Number(match[1])
  const end = Number(match[2])
  const total = Number(match[3])
  if (![start, end, total].every(Number.isSafeInteger)) return null
  if (end < start) return null
  return { start, end, total }
}

class BodyReadError extends StorageError {
  readonly receivedBytes: number

  constructor(message: string, receivedBytes: number, detail?: string) {
    super('invalid-range-response', message, { detail })
    this.receivedBytes = receivedBytes
  }
}

async function readBodyBounded(
  response: Response,
  expectedLength: number,
  maxBytes: number,
): Promise<Uint8Array> {
  const contentLengthHeader = response.headers.get('content-length')
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader)
    if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
      await response.body?.cancel().catch(() => undefined)
      throw new BodyReadError('The response declared an invalid Content-Length.', 0, contentLengthHeader)
    }
    if (contentLength > maxBytes) {
      await response.body?.cancel().catch(() => undefined)
      throw new BodyReadError(
        `The response declared ${contentLength} bytes, above the ${maxBytes}-byte limit.`,
        contentLength,
      )
    }
    if (contentLength !== expectedLength) {
      await response.body?.cancel().catch(() => undefined)
      throw new BodyReadError(
        `The response declared ${contentLength} bytes but ${expectedLength} were requested.`,
        0,
      )
    }
  }

  if (!response.body) {
    const buffer = await response.arrayBuffer()
    if (buffer.byteLength !== expectedLength) {
      throw new BodyReadError(
        `The response contained ${buffer.byteLength} bytes but ${expectedLength} were requested.`,
        buffer.byteLength,
      )
    }
    return new Uint8Array(buffer)
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      received += value.byteLength
      if (received > maxBytes || received > expectedLength) {
        await reader.cancel().catch(() => undefined)
        throw new BodyReadError(
          `The response exceeded the expected ${expectedLength} bytes.`,
          received,
        )
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (received !== expectedLength) {
    throw new BodyReadError(
      `The response contained ${received} bytes but ${expectedLength} were requested.`,
      received,
    )
  }
  const output = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

function driveRateLimitReason(detail: unknown): boolean {
  const text = typeof detail === 'string' ? detail.toLowerCase() : ''
  return (
    text.includes('ratelimitexceeded') ||
    text.includes('userratelimitexceeded') ||
    text.includes('downloadquotaexceeded') ||
    text.includes('sharingratelimitexceeded')
  )
}

async function readErrorDetail(response: Response): Promise<string | undefined> {
  if (!response.body) return undefined
  try {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      if (total + value.byteLength > 16 * 1024) {
        await reader.cancel().catch(() => undefined)
        break
      }
      chunks.push(value)
      total += value.byteLength
    }
    reader.releaseLock()
    const text = new TextDecoder().decode(
      chunks.length === 1 ? chunks[0] : concatChunks(chunks, total),
    )
    try {
      const parsed: unknown = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && 'error' in parsed) {
        const error = (parsed as { error?: { message?: unknown; errors?: unknown } }).error
        if (error && typeof error === 'object') {
          const errors = Array.isArray(error.errors) ? error.errors : []
          const reasons = errors
            .map(item =>
              item && typeof item === 'object' && 'reason' in item
                ? String((item as { reason?: unknown }).reason)
                : '',
            )
            .filter(Boolean)
            .join(',')
          const message = typeof error.message === 'string' ? error.message : ''
          return [reasons, message].filter(Boolean).join(': ').slice(0, 500)
        }
      }
      return text.slice(0, 500)
    } catch {
      return text.slice(0, 500)
    }
  } catch {
    return undefined
  }
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const output = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

function normalizeEtag(value: string): string {
  return value.trim().replace(/^W\//, '')
}

export class HttpRangeFile extends BaseRandomAccessFile {
  readonly name: string
  readonly size: number
  readonly url: string
  readonly identity: HttpFileIdentity
  private readonly getHeaders: () => Promise<Record<string, string>> | Record<string, string>
  private readonly telemetry: StorageTelemetry | undefined
  private readonly fetchImpl: typeof fetch
  private readonly maxAttempts: number
  private readonly requestTimeoutMs: number
  private readonly retryBaseDelayMs: number
  private readonly retryMaxDelayMs: number
  private readonly maxResponseBytes: number
  private readonly allowFullFileResponse: boolean
  private readonly random: () => number
  private readonly sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>
  private readonly now: () => number
  private observedEtag: string | undefined
  private readonly activeControllers = new Set<AbortController>()

  constructor(options: HttpRangeFileOptions) {
    super()
    const parsedUrl = new URL(options.url)
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      throw new StorageError('invalid-argument', 'Only HTTP(S) URLs can be read.')
    }
    if (!Number.isSafeInteger(options.size) || options.size < 0) {
      throw new StorageError('invalid-argument', 'The remote file size is invalid.')
    }
    this.url = parsedUrl.toString()
    this.name = options.name
    this.size = options.size
    this.getHeaders = options.headers ?? (() => ({}))
    this.telemetry = options.telemetry
    const providedFetch = options.fetchImpl ?? globalThis.fetch
    this.fetchImpl = (input, init) => providedFetch(input, init)
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 4)
    this.requestTimeoutMs = Math.max(1, options.requestTimeoutMs ?? 30_000)
    this.retryBaseDelayMs = Math.max(1, options.retryBaseDelayMs ?? 400)
    this.retryMaxDelayMs = Math.max(this.retryBaseDelayMs, options.retryMaxDelayMs ?? 8_000)
    this.maxResponseBytes = Math.max(1024, options.maxResponseBytes ?? 64 * 1024 * 1024)
    this.allowFullFileResponse = options.allowFullFileResponse ?? false
    this.identity = { ...options.identity }
    this.random = options.random ?? Math.random
    this.sleep = options.sleep ?? defaultSleep
    this.now = options.now ?? (() => performance.now())
    if (this.identity.etag) this.observedEtag = normalizeEtag(this.identity.etag)
  }

  override async read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    const range = this.validate(offset, length)
    if (length === 0) return new Uint8Array(0)
    if (range.endExclusive > this.size) {
      throw new StorageError('invalid-argument', 'The requested range is beyond the remote file.')
    }
    let lastError: StorageError | null = null

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      if (signal?.aborted) {
        throw new StorageError('aborted', 'The read was cancelled.', { cause: signal.reason })
      }
      if (this.closed) throw new StorageError('closed', 'This file has been closed.')

      let headers: Record<string, string>
      try {
        headers = await this.getHeaders()
      } catch (error) {
        throw new StorageError('auth-required', 'Google Drive authorization is required.', {
          detail: error instanceof Error ? error.message : undefined,
        })
      }
      if (signal?.aborted) {
        throw new StorageError('aborted', 'The read was cancelled.')
      }

      const startedAt = this.now()
      const timeout = withTimeout(signal, this.requestTimeoutMs)
      const controller = new AbortController()
      const linkAbort = () => controller.abort(timeout.signal.reason)
      timeout.signal.addEventListener('abort', linkAbort, { once: true })
      this.activeControllers.add(controller)
      if (timeout.signal.aborted) linkAbort()

      const requestHeaders: Record<string, string> = {
        ...headers,
        Range: `bytes=${offset}-${range.endExclusive - 1}`,
      }

      let response: Response
      try {
        response = await this.fetchImpl(this.url, {
          method: 'GET',
          headers: requestHeaders,
          signal: controller.signal,
          mode: 'cors',
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'follow',
          referrerPolicy: 'no-referrer',
        })
      } catch (error) {
        const durationMs = this.now() - startedAt
        this.activeControllers.delete(controller)
        timeout.cleanup()
        timeout.signal.removeEventListener('abort', linkAbort)
        const abortCode = this.classifyFetchFailure(error, signal, timeout.didTimeout())
        this.recordAttempt({
          offset,
          length,
          attempt,
          status: null,
          receivedBytes: 0,
          durationMs,
          outcome: abortCode === 'aborted' ? 'aborted' : 'error',
          errorCode: abortCode,
        })
        const storageError = new StorageError(
          abortCode,
          abortCode === 'aborted'
            ? 'The read was cancelled.'
            : abortCode === 'timeout'
              ? 'The range request timed out.'
              : 'The range request failed before a response was received.',
          { cause: error, retryable: abortCode === 'network' || abortCode === 'timeout' },
        )
        if (!this.shouldRetry(storageError, attempt, signal)) throw storageError
        lastError = storageError
        await this.waitBeforeRetry(attempt, null, signal)
        continue
      }

      let receivedBytes = 0
      try {
        const result = await this.handleResponse(response, offset, length, signal)
        receivedBytes = result.bytes.length
        this.activeControllers.delete(controller)
        timeout.cleanup()
        timeout.signal.removeEventListener('abort', linkAbort)
        this.recordAttempt({
          offset,
          length,
          attempt,
          status: response.status,
          receivedBytes,
          durationMs: this.now() - startedAt,
          outcome: 'success',
          ...result.headers,
        })
        return result.bytes
      } catch (error) {
        const durationMs = this.now() - startedAt
        this.activeControllers.delete(controller)
        timeout.cleanup()
        timeout.signal.removeEventListener('abort', linkAbort)
        const storageError =
          error instanceof BodyReadError
            ? error
            : error instanceof StorageError
              ? error
              : this.classifyResponseFailure(error, response.status)
        receivedBytes =
          error instanceof BodyReadError
            ? error.receivedBytes
            : storageError.code === 'unexpected-full-response'
              ? 0
              : receivedBytes
        this.recordAttempt({
          offset,
          length,
          attempt,
          status: response.status,
          receivedBytes,
          durationMs,
          outcome: storageError.code === 'aborted' ? 'aborted' : 'error',
          errorCode: storageError.code,
        })
        if (!this.shouldRetry(storageError, attempt, signal)) throw storageError
        lastError = storageError
        const retryAfter = parseRetryAfter(response.headers.get('retry-after'))
        await this.waitBeforeRetry(attempt, retryAfter, signal)
        continue
      }
    }

    throw (
      lastError ??
      new StorageError('network', 'The range request failed after multiple attempts.')
    )
  }

  override async close(): Promise<void> {
    this.closed = true
    for (const controller of this.activeControllers) {
      controller.abort(new DOMException('File closed', 'AbortError'))
    }
    this.activeControllers.clear()
  }

  private async handleResponse(
    response: Response,
    offset: number,
    length: number,
    signal: AbortSignal | undefined,
  ): Promise<{
    bytes: Uint8Array
    headers: { contentRangePresent: boolean; contentRangeValidated: boolean }
  }> {
    const status = response.status
    if (status === 206) {
      const rawContentRange = response.headers.get('content-range')
      const contentRangePresent = rawContentRange !== null
      let contentRangeValidated = false
      if (rawContentRange !== null) {
        const parsed = parseContentRange(rawContentRange)
        if (!parsed) {
          await response.body?.cancel().catch(() => undefined)
          throw new StorageError(
            'invalid-range-response',
            'The server returned an invalid Content-Range header.',
            { status, detail: rawContentRange },
          )
        }
        if (parsed.start !== offset || parsed.end !== offset + length - 1) {
          await response.body?.cancel().catch(() => undefined)
          throw new StorageError(
            'invalid-range-response',
            `The server returned bytes ${parsed.start}–${parsed.end}, but ${offset}–${offset + length - 1} were requested.`,
            { status },
          )
        }
        if (parsed.total !== this.size) {
          await response.body?.cancel().catch(() => undefined)
          throw new StorageError(
            'file-changed',
            'The remote file size changed while it was open. Reload the file.',
            { status, detail: `Content-Range total ${parsed.total}, expected ${this.size}.` },
          )
        }
        contentRangeValidated = true
      }
      this.checkEtag(response, status)
      this.checkContentEncoding(response, status)
      const bytes = await readBodyBounded(response, length, this.maxResponseBytes)
      if (signal?.aborted) {
        throw new StorageError('aborted', 'The read was cancelled.')
      }
      return { bytes, headers: { contentRangePresent, contentRangeValidated } }
    }

    if (status === 200) {
      const coversWholeFile = offset === 0 && length === this.size
      if (this.allowFullFileResponse && coversWholeFile) {
        this.checkContentEncoding(response, status)
        const bytes = await readBodyBounded(response, this.size, this.maxResponseBytes)
        return {
          bytes,
          headers: { contentRangePresent: false, contentRangeValidated: false },
        }
      }
      await response.body?.cancel().catch(() => undefined)
      throw new StorageError(
        'unexpected-full-response',
        'The server ignored the Range header and tried to return the whole file. ParquetCat stopped the request instead of accepting a full download.',
        { status },
      )
    }

    if (status === 401) {
      await response.body?.cancel().catch(() => undefined)
      throw new StorageError('auth-required', 'Google Drive authorization has expired or is missing.', {
        status,
      })
    }

    if (status === 403) {
      const detail = await readErrorDetail(response)
      const rateLimited = driveRateLimitReason(detail)
      throw new StorageError(
        rateLimited ? 'rate-limited' : 'permission-denied',
        rateLimited
          ? 'Google Drive is rate-limiting requests. ParquetCat will retry.'
          : 'Google Drive denied access to this file.',
        { status, retryable: rateLimited, detail },
      )
    }

    if (status === 404) {
      await response.body?.cancel().catch(() => undefined)
      throw new StorageError(
        'not-found',
        'The file was not found in Google Drive. It may have been deleted, or this account may not have access.',
        { status },
      )
    }

    if (status === 416) {
      await response.body?.cancel().catch(() => undefined)
      throw new StorageError(
        'range-not-satisfiable',
        'The server rejected the requested byte range. The file may have changed or its size may be incorrect.',
        { status },
      )
    }

    if (status === 429) {
      await response.body?.cancel().catch(() => undefined)
      throw new StorageError('rate-limited', 'The server is rate-limiting requests.', {
        status,
        retryable: true,
      })
    }

    if (status >= 500) {
      await response.body?.cancel().catch(() => undefined)
      throw new StorageError('server', `The remote server returned HTTP ${status}.`, {
        status,
        retryable: true,
      })
    }

    const detail = await readErrorDetail(response)
    throw new StorageError('server', `The remote server returned HTTP ${status}.`, {
      status,
      detail,
    })
  }

  private classifyFetchFailure(
    error: unknown,
    callerSignal: AbortSignal | undefined,
    didTimeout: boolean,
  ): 'aborted' | 'timeout' | 'network' {
    if (callerSignal?.aborted || (error instanceof DOMException && error.name === 'AbortError' && !didTimeout)) {
      return 'aborted'
    }
    if (didTimeout || (error instanceof DOMException && error.name === 'TimeoutError')) {
      return 'timeout'
    }
    return 'network'
  }

  private classifyResponseFailure(error: unknown, status: number): StorageError {
    if (isAbortError(error)) {
      return new StorageError('aborted', 'The read was cancelled.', { status, cause: error })
    }
    return new StorageError('unknown', 'The range response could not be processed.', {
      status,
      cause: error,
    })
  }

  private checkEtag(response: Response, status: number): void {
    const rawEtag = response.headers.get('etag')
    if (!rawEtag) return
    const etag = normalizeEtag(rawEtag)
    if (this.observedEtag && etag !== this.observedEtag) {
      throw new StorageError(
        'file-changed',
        'The remote file changed while it was open. Reload the file to continue.',
        { status, detail: 'The ETag changed between range requests.' },
      )
    }
    this.observedEtag = etag
  }

  private checkContentEncoding(response: Response, status: number): void {
    const encoding = response.headers.get('content-encoding')
    if (encoding && encoding.toLowerCase() !== 'identity') {
      throw new StorageError(
        'invalid-range-response',
        'The server applied content encoding to a byte range. Reliable random access is not possible.',
        { status },
      )
    }
  }

  private shouldRetry(error: StorageError, attempt: number, signal: AbortSignal | undefined): boolean {
    if (signal?.aborted || error.code === 'aborted') return false
    return error.retryable && attempt < this.maxAttempts
  }

  private async waitBeforeRetry(
    attempt: number,
    retryAfterMs: number | null,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const delay =
      retryAfterMs ??
      jitterDelay(attempt - 1, this.retryBaseDelayMs, this.retryMaxDelayMs, this.random)
    await this.sleep(delay, signal)
  }

  private recordAttempt(event: {
    offset: number
    length: number
    attempt: number
    status: number | null
    receivedBytes: number
    durationMs: number
    outcome: 'success' | 'error' | 'aborted'
    errorCode?: StorageError['code']
    contentRangePresent?: boolean
    contentRangeValidated?: boolean
  }): void {
    this.telemetry?.onHttpAttempt?.({
      kind: 'http-attempt',
      offset: event.offset,
      length: event.length,
      attempt: event.attempt,
      status: event.status,
      receivedBytes: event.receivedBytes,
      durationMs: event.durationMs,
      outcome: event.outcome,
      ...(event.errorCode ? { errorCode: event.errorCode } : {}),
      ...(event.contentRangePresent !== undefined
        ? { contentRangePresent: event.contentRangePresent }
        : {}),
      ...(event.contentRangeValidated !== undefined
        ? { contentRangeValidated: event.contentRangeValidated }
        : {}),
    })
  }
}
