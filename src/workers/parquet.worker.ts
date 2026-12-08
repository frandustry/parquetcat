import { StorageError, type RandomAccessFile, type StorageErrorCode } from '../storage/types.js'
import { serializeParquetError } from '../engines/parquet/footer.js'
import { readDatasetMetadata, type ParsedDataset } from '../engines/parquet/metadata.js'
import { readPreviewRows } from '../engines/parquet/preview.js'
import type {
  ParquetSafetyLimits,
  SerializedError,
  WorkerRequest,
  WorkerResponse,
} from '../engines/parquet/types.js'

const ctx = self as unknown as DedicatedWorkerGlobalScope

interface PendingRead {
  operationId: number
  length: number
  resolve: (data: ArrayBuffer) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const STORAGE_CODES = new Set<StorageErrorCode>([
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
])

function bridgeError(code: string, message: string): StorageError {
  return new StorageError(
    STORAGE_CODES.has(code as StorageErrorCode) ? (code as StorageErrorCode) : 'unknown',
    message,
  )
}

let fileInfo: { name: string; size: number; limits: ParquetSafetyLimits } | null = null
let parsed: ParsedDataset | null = null
let nextReadId = 1
const pendingReads = new Map<number, PendingRead>()
const cancelledOperations = new Set<number>()
const runningOperations = new Set<number>()

function post(message: WorkerResponse): void {
  ctx.postMessage(message)
}

function rejectReadsForOperation(operationId: number, code: string, message: string): void {
  for (const [id, pending] of pendingReads) {
    if (pending.operationId !== operationId) continue
    clearTimeout(pending.timer)
    pendingReads.delete(id)
    pending.reject(bridgeError(code, message))
  }
}

function serialized(error: unknown): SerializedError {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    const candidate = error as { code: string; message?: unknown; detail?: unknown }
    return {
      code: candidate.code,
      message: typeof candidate.message === 'string' ? candidate.message : 'The operation failed.',
      ...(typeof candidate.detail === 'string' ? { detail: candidate.detail } : {}),
    }
  }
  return serializeParquetError(error)
}

function isAbort(error: unknown): boolean {
  if (error && typeof error === 'object') {
    const code = 'code' in error ? String(error.code) : ''
    const name = 'name' in error ? String(error.name) : ''
    if (code === 'aborted' || name === 'AbortError') return true
  }
  return false
}

function requestBytes(
  operationId: number,
  offset: number,
  length: number,
): Promise<ArrayBuffer> {
  if (!fileInfo) {
    return Promise.reject(bridgeError('closed', 'No file is open.'))
  }
  if (cancelledOperations.has(operationId)) {
    return Promise.reject(bridgeError('aborted', 'The operation was cancelled.'))
  }
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 0 ||
    offset + length > fileInfo.size
  ) {
    return Promise.reject(bridgeError('invalid-argument', 'Invalid byte range requested.'))
  }
  const id = nextReadId++
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingReads.delete(id)
      reject(bridgeError('timeout', 'The range read timed out.'))
    }, 60_000)
    pendingReads.set(id, { operationId, length, resolve, reject, timer })
    post({ type: 'read-request', id, operationId, offset, length })
  })
}

function accessorForOperation(operationId: number): RandomAccessFile {
  if (!fileInfo) throw bridgeError('closed', 'No file is open.')
  const size = fileInfo.size
  return {
    name: fileInfo.name,
    size,
    read: (offset, length) => requestBytes(operationId, offset, length).then(buffer => new Uint8Array(buffer)),
    close: async () => undefined,
  }
}

async function runOperation(
  operationId: number,
  task: () => Promise<void>,
): Promise<void> {
  if (runningOperations.has(operationId)) return
  for (const running of runningOperations) {
    if (!cancelledOperations.has(running)) {
      post({
        type: 'error',
        operationId,
        error: { code: 'invalid-argument', message: 'The parser is busy with another operation.' },
      })
      return
    }
  }
  runningOperations.add(operationId)
  try {
    await task()
  } catch (error) {
    if (cancelledOperations.has(operationId) || isAbort(error)) {
      post({ type: 'cancelled', operationId })
    } else {
      post({ type: 'error', operationId, error: serialized(error) })
    }
  } finally {
    runningOperations.delete(operationId)
    cancelledOperations.delete(operationId)
    rejectReadsForOperation(operationId, 'aborted', 'The operation has finished.')
  }
}

function hasUncancelledOperation(): boolean {
  for (const id of runningOperations) {
    if (!cancelledOperations.has(id)) return true
  }
  return false
}

function handleOpen(message: Extract<WorkerRequest, { type: 'open' }>): void {
  if (hasUncancelledOperation()) {
    post({
      type: 'error',
      operationId: message.operationId,
      error: { code: 'invalid-argument', message: 'The parser is busy with another operation.' },
    })
    return
  }
  if (
    !Number.isSafeInteger(message.fileSize) ||
    message.fileSize < 1 ||
    typeof message.fileName !== 'string' ||
    message.fileName.length === 0 ||
    message.fileName.length > 1000
  ) {
    post({
      type: 'error',
      operationId: message.operationId,
      error: { code: 'invalid-argument', message: 'Invalid file information.' },
    })
    return
  }
  fileInfo = {
    name: message.fileName,
    size: message.fileSize,
    limits: message.limits,
  }
  parsed = null
  void runOperation(message.operationId, async () => {
    const startedAt = performance.now()
    const result = await readDatasetMetadata(
      accessorForOperation(message.operationId),
      message.limits,
    )
    if (cancelledOperations.has(message.operationId)) return
    parsed = result
    post({
      type: 'metadata',
      operationId: message.operationId,
      metadata: result.info,
      decodeMs: performance.now() - startedAt,
    })
  })
}

function handlePreview(message: Extract<WorkerRequest, { type: 'preview' }>): void {
  if (!fileInfo || !parsed) {
    post({
      type: 'error',
      operationId: message.operationId,
      error: { code: 'closed', message: 'Open a file before requesting a preview.' },
    })
    return
  }
  if (hasUncancelledOperation()) {
    post({
      type: 'error',
      operationId: message.operationId,
      error: { code: 'invalid-argument', message: 'The parser is busy with another operation.' },
    })
    return
  }
  const parsedDataset = parsed
  const limits: ParquetSafetyLimits = fileInfo.limits
  void runOperation(message.operationId, async () => {
    const startedAt = performance.now()
    const result = await readPreviewRows(
      accessorForOperation(message.operationId),
      parsedDataset.metadata,
      parsedDataset.schemaTree,
      parsedDataset.info,
      limits,
      message.request,
    )
    if (cancelledOperations.has(message.operationId)) return
    post({
      type: 'preview',
      operationId: message.operationId,
      result,
      decodeMs: performance.now() - startedAt,
    })
  })
}

ctx.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const message = event.data
  switch (message.type) {
    case 'open':
      handleOpen(message)
      break
    case 'preview':
      handlePreview(message)
      break
    case 'cancel':
      cancelledOperations.add(message.operationId)
      rejectReadsForOperation(message.operationId, 'aborted', 'The operation was cancelled.')
      break
    case 'close':
      fileInfo = null
      parsed = null
      for (const operationId of runningOperations) {
        cancelledOperations.add(operationId)
        rejectReadsForOperation(operationId, 'aborted', 'The parser was closed.')
      }
      break
    case 'read-response': {
      const pending = pendingReads.get(message.id)
      if (!pending || pending.operationId !== message.operationId) break
      pendingReads.delete(message.id)
      clearTimeout(pending.timer)
      if (cancelledOperations.has(message.operationId)) {
        pending.reject(bridgeError('aborted', 'The operation was cancelled.'))
      } else if (message.data.byteLength !== pending.length) {
        pending.reject(
          bridgeError(
            'invalid-range-response',
            `The byte bridge returned ${message.data.byteLength} bytes for a ${pending.length}-byte read.`,
          ),
        )
      } else {
        pending.resolve(message.data)
      }
      break
    }
    case 'read-error': {
      const pending = pendingReads.get(message.id)
      if (!pending || pending.operationId !== message.operationId) break
      pendingReads.delete(message.id)
      clearTimeout(pending.timer)
      pending.reject(bridgeError(message.error.code, message.error.message))
      break
    }
  }
}

export {}
