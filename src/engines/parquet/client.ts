import { serializeParquetError } from './footer.js'
import type {
  DatasetInfo,
  ParquetSafetyLimits,
  PreviewRequest,
  PreviewResult,
  SerializedError,
  WorkerRequest,
  WorkerResponse,
} from './types.js'
import {
  StorageError,
  type RandomAccessFile,
  type StorageErrorCode,
} from '../../storage/types.js'

export interface ParquetClientOptions {
  limits: ParquetSafetyLimits
  createWorker?: () => Worker
}

interface Operation {
  id: number
  kind: 'open' | 'preview'
  startedAt: number
  signal: AbortSignal | undefined
  abortHandler: (() => void) | undefined
  readControllers: Set<AbortController>
  resolve: (value: OpenResponse | PreviewResponse) => void
  reject: (error: unknown) => void
  settled: boolean
}

export interface OpenResponse {
  metadata: DatasetInfo
  decodeMs: number
  durationMs: number
}

export interface PreviewResponse {
  result: PreviewResult
  decodeMs: number
  durationMs: number
}

function serializeReadError(error: unknown): SerializedError {
  return serializeParquetError(error, 'network')
}

function isStorageCode(value: string): value is StorageErrorCode {
  return (
    [
      'auth-required',
      'permission-denied',
      'not-found',
      'range-not-satisfiable',
      'unexpected-full-response',
      'invalid-range-response',
      'file-changed',
      'rate-limited',
      'network',
      'timeout',
      'server',
      'invalid-argument',
      'invalid-parquet',
      'resource-limit',
      'unsupported',
      'closed',
      'aborted',
      'unknown',
    ] as const
  ).includes(value as StorageErrorCode)
}

/**
 * Main-thread bridge to the parquet worker. The worker has no access to OAuth
 * tokens: it requests byte ranges and this class serves them from the storage
 * layer. Only one metadata/preview operation runs at a time.
 */
export class ParquetClient {
  readonly file: RandomAccessFile
  private readonly limits: ParquetSafetyLimits
  private readonly worker: Worker
  private operation: Operation | null = null
  private nextOperationId = 1
  private closed = false
  private crashed = false

  constructor(file: RandomAccessFile, options: ParquetClientOptions) {
    this.file = file
    this.limits = options.limits
    this.worker = options.createWorker
      ? options.createWorker()
      : new Worker(new URL('../../workers/parquet.worker.ts', import.meta.url), {
          type: 'module',
          name: 'parquetcat-parser',
        })
    this.worker.onmessage = event => this.handleMessage(event.data as WorkerResponse)
    this.worker.onerror = event => {
      event.preventDefault()
      this.failWorker('The Parquet parser stopped unexpectedly.')
    }
    this.worker.onmessageerror = () => {
      this.failWorker('The Parquet parser returned an unreadable message.')
    }
  }

  open(signal?: AbortSignal): Promise<OpenResponse> {
    if (this.closed) {
      return Promise.reject(new StorageError('closed', 'This file has been closed.'))
    }
    if (this.crashed) {
      return Promise.reject(new StorageError('unknown', 'The Parquet parser is unavailable.'))
    }
    if (this.operation) {
      return Promise.reject(
        new StorageError('invalid-argument', 'The parser is already busy with another operation.'),
      )
    }
    return new Promise<OpenResponse>((resolve, reject) => {
      this.beginOperation('open', signal, resolve as (value: OpenResponse | PreviewResponse) => void, reject)
      const request: WorkerRequest = {
        type: 'open',
        operationId: this.operation!.id,
        fileName: this.file.name,
        fileSize: this.file.size,
        limits: this.limits,
      }
      this.worker.postMessage(request)
    })
  }

  preview(request: PreviewRequest, signal?: AbortSignal): Promise<PreviewResponse> {
    if (this.closed) {
      return Promise.reject(new StorageError('closed', 'This file has been closed.'))
    }
    if (this.crashed) {
      return Promise.reject(new StorageError('unknown', 'The Parquet parser is unavailable.'))
    }
    if (this.operation) {
      return Promise.reject(
        new StorageError('invalid-argument', 'The parser is already busy with another operation.'),
      )
    }
    return new Promise<PreviewResponse>((resolve, reject) => {
      this.beginOperation(
        'preview',
        signal,
        resolve as (value: OpenResponse | PreviewResponse) => void,
        reject,
      )
      const message: WorkerRequest = {
        type: 'preview',
        operationId: this.operation!.id,
        request,
      }
      this.worker.postMessage(message)
    })
  }

  cancel(): void {
    if (this.operation) this.cancelOperation(this.operation)
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    if (this.operation) this.cancelOperation(this.operation)
    try {
      const message: WorkerRequest = { type: 'close' }
      this.worker.postMessage(message)
    } catch {
      // The worker may already be gone.
    }
    this.worker.terminate()
  }

  private beginOperation(
    kind: 'open' | 'preview',
    signal: AbortSignal | undefined,
    resolve: (value: OpenResponse | PreviewResponse) => void,
    reject: (error: unknown) => void,
  ): Operation {
    const operation: Operation = {
      id: this.nextOperationId++,
      kind,
      startedAt: performance.now(),
      signal,
      abortHandler: undefined,
      readControllers: new Set(),
      resolve,
      reject,
      settled: false,
    }
    if (signal) {
      operation.abortHandler = () => this.cancelOperation(operation)
      signal.addEventListener('abort', operation.abortHandler, { once: true })
    }
    this.operation = operation
    return operation
  }

  private cancelOperation(operation: Operation): void {
    if (operation.settled) return
    this.settle(operation)
    for (const controller of operation.readControllers) {
      controller.abort(new DOMException('Operation cancelled', 'AbortError'))
    }
    operation.readControllers.clear()
    try {
      const message: WorkerRequest = { type: 'cancel', operationId: operation.id }
      this.worker.postMessage(message)
    } catch {
      // Worker already terminated.
    }
    operation.reject(new StorageError('aborted', 'The operation was cancelled.'))
  }

  private settle(operation: Operation): void {
    if (operation.settled) return
    operation.settled = true
    if (operation.signal && operation.abortHandler) {
      operation.signal.removeEventListener('abort', operation.abortHandler)
    }
    if (this.operation === operation) this.operation = null
  }

  private handleMessage(message: WorkerResponse): void {
    switch (message.type) {
      case 'read-request': {
        const operation = this.operation
        if (!operation || operation.settled || operation.id !== message.operationId) {
          this.respondReadError(message.id, message.operationId, {
            code: 'aborted',
            message: 'The operation is no longer active.',
          })
          return
        }
        if (
          !Number.isSafeInteger(message.offset) ||
          !Number.isSafeInteger(message.length) ||
          message.offset < 0 ||
          message.length < 0 ||
          message.offset + message.length > this.file.size
        ) {
          this.respondReadError(message.id, message.operationId, {
            code: 'invalid-argument',
            message: 'The parser requested an invalid byte range.',
          })
          return
        }
        const controller = new AbortController()
        operation.readControllers.add(controller)
        this.file.read(message.offset, message.length, controller.signal).then(
          data => {
            operation.readControllers.delete(controller)
            if (operation.settled) return
            if (data.byteLength !== message.length) {
              this.respondReadError(message.id, message.operationId, {
                code: 'invalid-range-response',
                message: `The data source returned ${data.byteLength} bytes for a ${message.length}-byte read.`,
              })
              return
            }
            try {
              const buffer =
                data.byteOffset === 0 &&
                data.byteLength === data.buffer.byteLength &&
                data.buffer instanceof ArrayBuffer
                  ? data.buffer
                  : data.slice().buffer
              const response: WorkerRequest = {
                type: 'read-response',
                id: message.id,
                operationId: message.operationId,
                data: buffer,
              }
              this.worker.postMessage(response, [buffer])
            } catch (error) {
              this.respondReadError(message.id, message.operationId, serializeReadError(error))
            }
          },
          error => {
            operation.readControllers.delete(controller)
            if (operation.settled) return
            this.respondReadError(message.id, message.operationId, serializeReadError(error))
          },
        )
        return
      }
      case 'metadata': {
        const operation = this.operation
        if (!operation || operation.kind !== 'open' || operation.id !== message.operationId) return
        this.settle(operation)
        operation.resolve({
          metadata: message.metadata,
          decodeMs: message.decodeMs,
          durationMs: performance.now() - operation.startedAt,
        })
        return
      }
      case 'preview': {
        const operation = this.operation
        if (!operation || operation.kind !== 'preview' || operation.id !== message.operationId) return
        this.settle(operation)
        operation.resolve({
          result: message.result,
          decodeMs: message.decodeMs,
          durationMs: performance.now() - operation.startedAt,
        })
        return
      }
      case 'error': {
        const operation = this.operation
        if (!operation || operation.id !== message.operationId) return
        this.settle(operation)
        operation.reject(
          new StorageError(
            isStorageCode(message.error.code) ? message.error.code : 'unknown',
            message.error.message,
            { ...(message.error.detail ? { detail: message.error.detail } : {}) },
          ),
        )
        return
      }
      case 'cancelled': {
        const operation = this.operation
        if (!operation || operation.id !== message.operationId) return
        this.settle(operation)
        operation.reject(new StorageError('aborted', 'The operation was cancelled.'))
        return
      }
    }
  }

  private respondReadError(id: number, operationId: number, error: SerializedError): void {
    try {
      const response: WorkerRequest = { type: 'read-error', id, operationId, error }
      this.worker.postMessage(response)
    } catch {
      // Worker already terminated.
    }
  }

  private failWorker(message: string): void {
    this.crashed = true
    if (this.operation) {
      const operation = this.operation
      this.settle(operation)
      for (const controller of operation.readControllers) {
        controller.abort(new DOMException('Worker failed', 'AbortError'))
      }
      operation.readControllers.clear()
      operation.reject(new StorageError('unknown', message))
    }
  }
}
