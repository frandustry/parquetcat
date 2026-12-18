import { config } from '../config.js'
import { DiagnosticsStore } from '../diagnostics/store.js'
import { formatLabel } from '../formats.js'
import { GoogleDriveFile, type DriveFileMetadata } from '../storage/drive.js'
import { StorageError, isAuthError } from '../storage/types.js'
import { formatCell } from '../engines/parquet/value.js'
import type { Cell, PreviewColumnType, PreviewRequest, PreviewResult } from '../engines/parquet/types.js'
import type { TabularColumn, TabularDatasetInfo, TabularFormat } from '../engines/tabular/types.js'
import {
  detectCsvEncodingFromSample,
  validateJsonEncodingSample,
  type TextEncoding,
} from '../engines/tabular/encoding.js'
import {
  createStreamingTextParser,
  type StreamingTextParser,
} from '../engines/tabular/streamingText.js'
import type {
  DatasetOpenResponse,
  DatasetSession,
  PreviewResponse,
  SqlEngineKind,
} from './types.js'
import type { SqlExecutionEngine } from '../engines/sql/types.js'

function abortedError(): StorageError {
  return new StorageError('aborted', 'The operation was cancelled.')
}

function sampleRows(rows: Record<string, unknown>[], max = 1000): Record<string, unknown>[] {
  return rows.length > max ? rows.slice(0, max) : rows
}

function mergeType(current: string | null, next: string): string {
  if (current === null || current === 'NULL') return next
  if (current === next) return current
  if ((current === 'BIGINT' && next === 'DOUBLE') || (current === 'DOUBLE' && next === 'BIGINT')) {
    return 'DOUBLE'
  }
  if (current === 'JSON' || next === 'JSON') return 'JSON'
  return 'VARCHAR'
}

function inferCsvType(rows: Record<string, unknown>[], column: string): string {
  let result: string | null = null
  for (const row of rows) {
    const raw = row[column]
    if (raw === null || raw === undefined) continue
    const text = String(raw).trim()
    if (text === '') continue
    let type: string
    if (/^(?:true|false)$/i.test(text)) type = 'BOOLEAN'
    else if (/^[+-]?\d+$/.test(text)) type = 'BIGINT'
    else if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) type = 'DOUBLE'
    else type = 'VARCHAR'
    result = mergeType(result, type)
    if (result === 'VARCHAR') break
  }
  return result ?? 'VARCHAR'
}

function inferJsonType(rows: Record<string, unknown>[], column: string): string {
  let result: string | null = null
  for (const row of rows) {
    const value = row[column]
    if (value === null || value === undefined) continue
    let type: string
    if (typeof value === 'boolean') type = 'BOOLEAN'
    else if (typeof value === 'number') {
      type = Number.isInteger(value) && Number.isSafeInteger(value) ? 'BIGINT' : 'DOUBLE'
    } else if (typeof value === 'string') type = 'VARCHAR'
    else if (typeof value === 'object') type = 'JSON'
    else type = 'VARCHAR'
    result = mergeType(result, type)
    if (result === 'VARCHAR') break
  }
  return result ?? 'NULL'
}

function inferColumns(
  format: TabularFormat,
  names: string[],
  rows: Record<string, unknown>[],
): TabularColumn[] {
  const sampled = sampleRows(rows)
  const json = format === 'json' || format === 'ndjson'
  return names.map(name => ({
    name,
    type: json ? inferJsonType(sampled, name) : inferCsvType(sampled, name),
    nullable: true,
  }))
}

function parseCsvValue(raw: unknown, type: string): unknown {
  if (raw === null || raw === undefined) return null
  const text = String(raw)
  if (text.trim() === '') return null
  if (type === 'BOOLEAN') {
    const lower = text.trim().toLowerCase()
    if (lower === 'true') return true
    if (lower === 'false') return false
    return text
  }
  if (type === 'BIGINT' && /^[+-]?\d+$/.test(text.trim())) {
    try {
      return BigInt(text.trim())
    } catch {
      return text
    }
  }
  if (type === 'DOUBLE' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text.trim())) {
    const value = Number(text)
    return Number.isFinite(value) ? value : text
  }
  return text
}

function streamingWarnings(
  format: TabularFormat,
  encoding: TextEncoding,
  encodingWarning: string | null,
  limitReached: boolean,
): string[] {
  const warnings: string[] = []
  if (format === 'csv' || format === 'tsv') {
    warnings.push(
      'Column names and types are inferred from the previewed text sample. Loading SQL uses DuckDB inference over the full file snapshot.',
    )
  } else {
    warnings.push(
      'Column names and types are inferred from the previewed JSON records. Loading SQL uses DuckDB inference over the full file snapshot.',
    )
  }
  warnings.push(
    'This Drive file is previewed with sequential byte-range requests. The row count and schema are based on rows read so far; loading SQL requires an explicit full-file snapshot.',
  )
  if (encodingWarning) warnings.push(encodingWarning)
  else if (encoding === 'utf-8' && (format === 'csv' || format === 'tsv')) {
    // UTF-8 is the default; no extra notice needed.
  }
  if (limitReached) {
    warnings.push(
      `Streaming preview is limited to the first ${config.limits.maxStreamingPreviewRows.toLocaleString()} rows. Use SQL to load the full snapshot for complete results.`,
    )
  }
  return warnings
}

export interface OpenDriveStreamingOptions {
  metadata: DriveFileMetadata
  format: 'csv' | 'tsv' | 'json' | 'ndjson'
  tokenProvider: () => string
  resourceKey?: string | undefined
  signal?: AbortSignal
}

class StreamingTextSession implements DatasetSession {
  readonly kind = 'drive' as const
  readonly format: 'csv' | 'tsv' | 'json' | 'ndjson'
  readonly fileName: string
  readonly fileSize: number
  readonly diagnostics: DiagnosticsStore
  readonly driveMetadata: DriveFileMetadata
  readonly localFile = null
  readonly sqlEngine: SqlExecutionEngine | null = null
  readonly sqlEngineKind: SqlEngineKind | null = null
  readonly sqlPreloaded = false
  readonly sqlSnapshotOptions: { format: TabularFormat; encoding?: TextEncoding }
  openResult: DatasetOpenResponse
  private readonly adapter: GoogleDriveFile
  private readonly parser: StreamingTextParser
  private rowsEof: boolean
  private bytesRead: number
  private fetchedBytes: number
  private closed = false
  private ensureQueue: Promise<void> = Promise.resolve()

  constructor(options: {
    format: 'csv' | 'tsv' | 'json' | 'ndjson'
    metadata: DriveFileMetadata
    diagnostics: DiagnosticsStore
    adapter: GoogleDriveFile
    parser: StreamingTextParser
    encoding: TextEncoding
    rowsEof: boolean
    bytesRead: number
    fetchedBytes: number
    metadataInfo: TabularDatasetInfo
    decodeMs: number
    durationMs: number
  }) {
    this.format = options.format
    this.fileName = options.metadata.name
    this.fileSize = options.metadata.size
    this.diagnostics = options.diagnostics
    this.driveMetadata = options.metadata
    this.adapter = options.adapter
    this.parser = options.parser
    this.rowsEof = options.rowsEof
    this.bytesRead = options.bytesRead
    this.fetchedBytes = options.fetchedBytes
    this.sqlSnapshotOptions = {
      format: options.format,
      ...(options.format === 'csv' || options.format === 'tsv' ? { encoding: options.encoding } : {}),
    }
    this.openResult = {
      metadata: options.metadataInfo,
      decodeMs: options.decodeMs,
      durationMs: options.durationMs,
    }
  }

  readRaw(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    if (this.closed) {
      return Promise.reject(new StorageError('closed', 'This dataset has been closed.'))
    }
    return this.adapter.read(offset, length, signal)
  }

  preview(request: PreviewRequest, signal?: AbortSignal): Promise<PreviewResponse> {
    if (this.closed) {
      return Promise.reject(new StorageError('closed', 'This dataset has been closed.'))
    }
    if (signal?.aborted) return Promise.reject(abortedError())
    const offset = Number.isSafeInteger(request.offset) && request.offset >= 0 ? request.offset : -1
    const limit = Number.isSafeInteger(request.limit) ? request.limit : 0
    if (offset < 0 || limit < 1 || limit > config.limits.maxPreviewRows) {
      return Promise.reject(new StorageError('invalid-argument', 'Invalid preview range.'))
    }
    if (request.columns.length > config.limits.maxPreviewColumns) {
      return Promise.reject(
        new StorageError('invalid-argument', 'Select a bounded set of columns to preview.'),
      )
    }
    const metadata = this.openResult.metadata as TabularDatasetInfo
    const validNames = new Set(metadata.columns.map(column => column.name))
    for (const column of request.columns) {
      if (!validNames.has(column)) {
        return Promise.reject(
          new StorageError('invalid-argument', `Unknown preview column: ${column}`),
        )
      }
    }
    const started = performance.now()
    return this.enqueueEnsure(offset + limit, signal, false).then(() => {
      if (signal?.aborted) throw abortedError()
      const columns = metadata.columns.filter(column => request.columns.includes(column.name))
      const previewColumns: PreviewColumnType[] = columns.map(column => ({
        name: column.name,
        physicalType: null,
        logicalType: column.type,
        convertedType: null,
        precision: null,
        scale: null,
        isDate: false,
        isTimestamp: false,
        warning: null,
      }))
      const slice = this.parser.rows.slice(offset, offset + limit)
      const rows: Record<string, Cell>[] = slice.map(row => {
        const record: Record<string, Cell> = {}
        for (const column of columns) {
          const raw = row[column.name]
          const value =
            this.format === 'json' || this.format === 'ndjson'
              ? raw
              : parseCsvValue(raw, column.type)
          record[column.name] = formatCell(value, undefined)
        }
        return record
      })
      const totalRowsKnown = this.rowsEof && !this.parser.limitReached
      const hasMore =
        this.parser.rows.length > offset + limit ||
        (!this.rowsEof && !this.parser.limitReached)
      const result: PreviewResult = {
        offset,
        availableRows: BigInt(this.parser.rows.length),
        columnNames: columns.map(column => column.name),
        columns: previewColumns,
        rows,
        clamped: totalRowsKnown && offset + limit > this.parser.rows.length,
        decodedBytes: 0,
        hasMore,
        totalRowsKnown,
      }
      return {
        result,
        decodeMs: 0,
        durationMs: performance.now() - started,
      }
    })
  }

  private enqueueEnsure(
    target: number,
    signal: AbortSignal | undefined,
    allowPartial: boolean,
  ): Promise<void> {
    const run = this.ensureQueue.then(() =>
      this.ensureRows(target, signal, allowPartial),
    )
    this.ensureQueue = run.catch(() => undefined)
    return run
  }

  private async ensureRows(
    target: number,
    signal: AbortSignal | undefined,
    allowPartial: boolean,
  ): Promise<void> {
    while (
      this.parser.rows.length < target &&
      !this.rowsEof &&
      !this.parser.limitReached
    ) {
      if (signal?.aborted) throw abortedError()
      if (this.fetchedBytes >= config.limits.streamingPreviewByteBudget) {
        if (!allowPartial) {
          throw new StorageError(
            'resource-limit',
            'Streaming preview reached its byte budget. Load SQL to use the full snapshot.',
          )
        }
        break
      }
      const remaining = this.fileSize - this.bytesRead
      if (remaining <= 0) {
        this.rowsEof = true
        break
      }
      const length = Math.min(
        config.limits.streamingChunkBytes,
        remaining,
        config.limits.streamingPreviewByteBudget - this.fetchedBytes,
      )
      if (length <= 0) break
      let chunk: Uint8Array
      try {
        chunk = await this.adapter.read(this.bytesRead, length, signal)
      } catch (error) {
        if (signal?.aborted) throw abortedError()
        throw error
      }
      if (chunk.byteLength !== length) {
        throw new StorageError(
          'invalid-range-response',
          `Google Drive returned ${chunk.byteLength} bytes instead of ${length}.`,
        )
      }
      this.bytesRead += chunk.byteLength
      this.fetchedBytes += chunk.byteLength
      const eof = this.bytesRead >= this.fileSize
      try {
        this.parser.pushBytes(chunk, eof)
      } catch (error) {
        if (error instanceof StorageError) throw error
        throw new StorageError(
          'invalid-argument',
          error instanceof Error ? error.message : 'The text preview could not be parsed.',
          { cause: error },
        )
      }
      if (eof) this.rowsEof = true
      if (this.parser.limitReached) break
    }
    if (signal?.aborted) throw abortedError()
  }

  cancel(): void {
    // Preview cancellation is driven by the AbortSignal passed to read().
  }

  isAuthError(error: unknown): boolean {
    return isAuthError(error)
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.adapter.close().catch(() => undefined)
  }
}

export async function openDriveStreamingTextDataset(
  options: OpenDriveStreamingOptions,
): Promise<DatasetSession> {
  const started = performance.now()
  const diagnostics = new DiagnosticsStore()
  const adapter = new GoogleDriveFile({
    metadata: options.metadata,
    tokenProvider: options.tokenProvider,
    ...(options.resourceKey ? { resourceKey: options.resourceKey } : {}),
    telemetry: diagnostics,
    maxAttempts: config.limits.maxRequestAttempts,
    requestTimeoutMs: config.limits.requestTimeoutMs,
    maxResponseBytes: config.limits.maxResponseBytes,
  })
  try {
    if (options.metadata.size <= 0) {
      throw new StorageError('invalid-argument', 'That Google Drive file is empty.')
    }
    const firstLength = Math.min(config.limits.streamingChunkBytes, options.metadata.size)
    const firstChunk = await adapter.read(0, firstLength, options.signal)
    if (firstChunk.byteLength !== firstLength) {
      throw new StorageError(
        'invalid-range-response',
        `Google Drive returned ${firstChunk.byteLength} bytes instead of ${firstLength}.`,
      )
    }
    let encoding: TextEncoding = 'utf-8'
    let encodingWarning: string | null = null
    const truncatedSample = firstLength < options.metadata.size
    if (options.format === 'csv' || options.format === 'tsv') {
      const detected = detectCsvEncodingFromSample(firstChunk, truncatedSample)
      encoding = detected.encoding
      encodingWarning = detected.warning
    } else {
      validateJsonEncodingSample(firstChunk, truncatedSample)
    }
    const parser = createStreamingTextParser(
      options.format,
      encoding,
      config.limits.maxStreamingPreviewRows,
    )
    let bytesRead = firstChunk.byteLength
    let fetchedBytes = firstChunk.byteLength
    let rowsEof = bytesRead >= options.metadata.size
    parser.pushBytes(firstChunk, rowsEof)

    const initialTarget = config.limits.defaultPreviewRows
    while (
      parser.rows.length < initialTarget &&
      !rowsEof &&
      !parser.limitReached &&
      fetchedBytes < config.limits.streamingInitialPreviewBytes
    ) {
      if (options.signal?.aborted) throw abortedError()
      const length = Math.min(
        config.limits.streamingChunkBytes,
        options.metadata.size - bytesRead,
        config.limits.streamingInitialPreviewBytes - fetchedBytes,
      )
      if (length <= 0) break
      const chunk = await adapter.read(bytesRead, length, options.signal)
      if (chunk.byteLength !== length) {
        throw new StorageError(
          'invalid-range-response',
          `Google Drive returned ${chunk.byteLength} bytes instead of ${length}.`,
        )
      }
      bytesRead += chunk.byteLength
      fetchedBytes += chunk.byteLength
      const eof = bytesRead >= options.metadata.size
      try {
        parser.pushBytes(chunk, eof)
      } catch (error) {
        if (error instanceof StorageError) throw error
        throw new StorageError(
          'invalid-argument',
          error instanceof Error ? error.message : 'The text preview could not be parsed.',
          { cause: error },
        )
      }
      if (eof) rowsEof = true
    }
    if (parser.rows.length === 0 && !rowsEof) {
      throw new StorageError(
        'resource-limit',
        'No complete records were found within the initial streaming preview limit. Load SQL to inspect the full snapshot.',
      )
    }
    const columns = inferColumns(options.format, parser.columnNames, parser.rows)
    const metadataInfo: TabularDatasetInfo = {
      kind: 'tabular',
      format: options.format,
      formatLabel: formatLabel(options.format),
      fileSize: options.metadata.size,
      numRows: BigInt(parser.rows.length),
      topLevelColumnCount: columns.length,
      leafColumnCount: columns.length,
      columns,
      tables: [
        {
          id: 'data',
          name: 'data',
          label: `${formatLabel(options.format)} data`,
          kind: 'file',
        },
      ],
      activeTable: {
        id: 'data',
        name: 'data',
        label: `${formatLabel(options.format)} data`,
        kind: 'file',
      },
      engine: 'stream',
      engineLabel: 'Range streaming preview',
      rowCountKnown: rowsEof && !parser.limitReached,
      warnings: streamingWarnings(
        options.format,
        encoding,
        encodingWarning,
        parser.limitReached,
      ),
      attachedAs: null,
    }
    const decodeMs = performance.now() - started
    return new StreamingTextSession({
      format: options.format,
      metadata: options.metadata,
      diagnostics,
      adapter,
      parser,
      encoding,
      rowsEof,
      bytesRead,
      fetchedBytes,
      metadataInfo,
      decodeMs,
      durationMs: decodeMs,
    })
  } catch (error) {
    await adapter.close().catch(() => undefined)
    throw error
  }
}
