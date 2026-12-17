import { parquetWriteBuffer } from 'hyparquet-writer'
import { formatCell } from '../parquet/value.js'
import type { Cell, PreviewColumnType, PreviewRequest, PreviewResult } from '../parquet/types.js'
import type {
  DatasetTable,
  TabularColumn,
} from '../tabular/types.js'
import type {
  ExportFormat,
  SqlColumn,
  SqlExecutionEngine,
  SqlQueryOptions,
  SqlResult,
} from '../sql/types.js'
import { StorageError } from '../../storage/types.js'
import {
  analyzeSqliteSql,
  buildBoundedSqliteQuery,
  SqliteSqlValidationError,
} from './sql.js'
import type {
  SqliteColumnRecord,
  SqliteRawResult,
  SqliteTableRecord,
  SqliteWorkerRequest,
  SqliteWorkerResponse,
} from './protocol.js'

const MAX_SQL_RESULT_ROWS = 5000
const MAX_SQL_RESULT_COLUMNS = 500
const MAX_SQL_RESULT_TEXT_BYTES = 32 * 1024 * 1024
const MAX_PREVIEW_ROWS = 500
const MAX_PREVIEW_COLUMNS = 500

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
  cleanup?: () => void
}

interface RequestOptions {
  signal?: AbortSignal | undefined
  cancelWorkerOnAbort?: boolean
}

type RequestPayload =
  | { type: 'list-tables' }
  | { type: 'describe'; table: string }
  | { type: 'count'; table: string }
  | { type: 'select-table'; table: string }
  | { type: 'preview'; table: string; columns: string[]; offset: number; limit: number }
  | { type: 'query'; sql: string; maxRows: number; maxColumns: number; maxTextBytes: number }

function uniqueColumnNames(names: string[]): string[] {
  const used = new Map<string, number>()
  return names.map((name, index) => {
    const count = used.get(name) ?? 0
    used.set(name, count + 1)
    return count === 0 ? name : `${name} (${index + 1})`
  })
}

function normalizeRawValue(value: unknown): unknown {
  if (value === null || value === undefined) return null
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'bigint') return value
  if (value instanceof Uint8Array) return value
  return String(value)
}

function inferColumnType(rows: unknown[][], index: number): string {
  for (const row of rows) {
    const value = row[index]
    if (value === null || value === undefined) continue
    if (typeof value === 'number' || typeof value === 'bigint') return 'NUMBER'
    if (typeof value === 'string') return 'TEXT'
    if (value instanceof Uint8Array) return 'BLOB'
    return 'TEXT'
  }
  return 'NULL'
}

function rawRowsToCells(
  raw: SqliteRawResult,
  maxRows: number,
): { columns: SqlColumn[]; rows: Record<string, Cell>[]; truncated: boolean } {
  const rawRows = raw.rows.slice(0, maxRows)
  const truncated = raw.rows.length > maxRows || raw.truncated
  const names = uniqueColumnNames(raw.columnNames)
  const columns: SqlColumn[] = names.map((name, index) => ({
    name,
    key: name,
    type: inferColumnType(rawRows, index),
    nullable: true,
  }))
  const rows: Record<string, Cell>[] = rawRows.map(row => {
    const record: Record<string, Cell> = {}
    for (let index = 0; index < names.length; index += 1) {
      const key = names[index]
      if (!key) continue
      record[key] = formatCell(normalizeRawValue(row[index]), undefined)
    }
    return record
  })
  return { columns, rows, truncated }
}

function bytesToHex(bytes: Uint8Array): string {
  let output = ''
  for (let index = 0; index < bytes.length; index += 1) {
    output += bytes[index]?.toString(16).padStart(2, '0') ?? '00'
  }
  return output
}

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return ''
  let text: string
  if (value instanceof Uint8Array) text = bytesToHex(value)
  else if (typeof value === 'bigint') text = value.toString()
  else text = String(value)
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

function jsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return null
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
    return value
  }
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Uint8Array) return `0x${bytesToHex(value)}`
  return String(value)
}

function encodeCsv(names: string[], rows: unknown[][]): Uint8Array {
  const lines = [names.map(csvEscape).join(',')]
  for (const row of rows) lines.push(row.map(csvEscape).join(','))
  return new TextEncoder().encode(`${lines.join('\n')}\n`)
}

function encodeJson(names: string[], rows: unknown[][]): Uint8Array {
  const objects = rows.map(row => {
    const record: Record<string, unknown> = {}
    for (let index = 0; index < names.length; index += 1) {
      const key = names[index]
      if (key) record[key] = jsonValue(row[index])
    }
    return record
  })
  return new TextEncoder().encode(JSON.stringify(objects))
}

function encodeParquet(names: string[], rows: unknown[][]): Uint8Array {
  if (names.length === 0) throw new Error('No columns to export.')
  const columnData = names.map((name, index) => {
    const values = rows.map(row => row[index])
    const nonNull = values.filter(value => value !== null && value !== undefined)
    const hasBinary = nonNull.some(value => value instanceof Uint8Array)
    const hasString = nonNull.some(value => typeof value === 'string')
    const hasNumber = nonNull.some(value => typeof value === 'number' || typeof value === 'bigint')
    if (hasBinary && !hasString && !hasNumber) {
      return {
        name,
        type: 'BYTE_ARRAY' as const,
        nullable: true,
        data: values.map(value =>
          value instanceof Uint8Array ? value : null,
        ) as unknown as unknown[],
      }
    }
    if (hasString || hasBinary || (!hasNumber && nonNull.length > 0)) {
      return {
        name,
        type: 'STRING' as const,
        nullable: true,
        data: values.map(value => {
          if (value === null || value === undefined) return null
          if (typeof value === 'string') return value
          if (value instanceof Uint8Array) return `0x${bytesToHex(value)}`
          return String(value)
        }),
      }
    }
    if (hasNumber) {
      return {
        name,
        type: 'DOUBLE' as const,
        nullable: true,
        data: values.map(value => {
          if (value === null || value === undefined) return null
          const number = typeof value === 'bigint' ? Number(value) : Number(value)
          return Number.isFinite(number) ? number : null
        }),
      }
    }
    return {
      name,
      type: 'STRING' as const,
      nullable: true,
      data: values.map(() => null),
    }
  })
  const buffer = parquetWriteBuffer({
    columnData: columnData as unknown as Parameters<typeof parquetWriteBuffer>[0]['columnData'],
    codec: 'UNCOMPRESSED',
  })
  return new Uint8Array(buffer)
}

/**
 * Main-thread bridge to the SQLite WASM worker. The full database snapshot is
 * retained only to recreate the worker if a running query is cancelled; it is
 * never persisted.
 */
export class SqliteEngine implements SqlExecutionEngine {
  private readonly bytes: Uint8Array
  private worker: Worker | null = null
  private workerPromise: Promise<void> | null = null
  private pending = new Map<number, PendingRequest>()
  private nextId = 1
  private closed = false
  private activeTable: string | null = null

  constructor(bytes: Uint8Array) {
    this.bytes = bytes
  }

  async listTables(): Promise<DatasetTable[]> {
    const data = await this.request<{ tables: SqliteTableRecord[] }>({ type: 'list-tables' })
    return data.tables.map(table => ({
      id: table.name,
      name: table.name,
      label: table.name,
      kind: table.kind,
    }))
  }

  async describeTable(table: string): Promise<TabularColumn[]> {
    const data = await this.request<{ columns: SqliteColumnRecord[] }>({
      type: 'describe',
      table,
    })
    return data.columns.map(column => ({
      name: column.name,
      type: column.type,
      nullable: column.nullable,
    }))
  }

  async countRows(table: string): Promise<bigint> {
    const data = await this.request<{ count: string }>({ type: 'count', table })
    if (!/^\d+$/.test(data.count)) throw new Error('Could not count rows in this SQLite table.')
    return BigInt(data.count)
  }

  async selectTable(table: string): Promise<void> {
    this.activeTable = table
    await this.request({ type: 'select-table', table })
  }

  async previewTable(
    table: string,
    request: PreviewRequest,
    availableRows: bigint,
    schema: readonly TabularColumn[],
  ): Promise<PreviewResult> {
    if (request.columns.length < 1 || request.columns.length > MAX_PREVIEW_COLUMNS) {
      throw new StorageError('invalid-argument', 'Select a bounded set of columns to preview.')
    }
    if (
      !Number.isSafeInteger(request.offset) ||
      request.offset < 0 ||
      !Number.isSafeInteger(request.limit) ||
      request.limit < 1 ||
      request.limit > MAX_PREVIEW_ROWS
    ) {
      throw new StorageError('invalid-argument', 'Invalid preview range.')
    }
    const data = await this.request<{ result: SqliteRawResult }>({
      type: 'preview',
      table,
      columns: request.columns,
      offset: request.offset,
      limit: request.limit,
    })
    const rawRows = data.result.rows.slice(0, request.limit)
    const names = data.result.columnNames
    const declared = new Map(schema.map(column => [column.name, column.type]))
    const columns: PreviewColumnType[] = names.map(name => ({
      name,
      physicalType: null,
      logicalType: declared.get(name) ?? inferColumnType(rawRows, names.indexOf(name)),
      convertedType: null,
      precision: null,
      scale: null,
      isDate: false,
      isTimestamp: false,
      warning: null,
    }))
    const rows: Record<string, Cell>[] = rawRows.map(row => {
      const record: Record<string, Cell> = {}
      for (let index = 0; index < names.length; index += 1) {
        const name = names[index]
        if (!name) continue
        record[name] = formatCell(normalizeRawValue(row[index]), undefined)
      }
      return record
    })
    const total =
      availableRows > BigInt(Number.MAX_SAFE_INTEGER)
        ? Number.MAX_SAFE_INTEGER
        : Number(availableRows)
    return {
      offset: request.offset,
      availableRows,
      columnNames: request.columns,
      columns,
      rows,
      clamped: request.offset + request.limit > total,
      decodedBytes: 0,
    }
  }

  async run(sql: string, options: SqlQueryOptions): Promise<SqlResult> {
    const analysis = analyzeSqliteSql(sql)
    const limit = Math.min(MAX_SQL_RESULT_ROWS, Math.max(1, Math.floor(options.limit)))
    if (options.signal?.aborted) throw new StorageError('aborted', 'The query was cancelled.')
    const bounded = buildBoundedSqliteQuery(analysis, limit)
    const startedAt = performance.now()
    try {
      const data = await this.request<{ result: SqliteRawResult }>(
        {
          type: 'query',
          sql: bounded,
          maxRows: limit + 1,
          maxColumns: MAX_SQL_RESULT_COLUMNS,
          maxTextBytes: MAX_SQL_RESULT_TEXT_BYTES,
        },
        { ...(options.signal ? { signal: options.signal } : {}), cancelWorkerOnAbort: true },
      )
      const converted = rawRowsToCells(data.result, limit)
      return {
        columns: converted.columns,
        rows: converted.rows,
        rowCount: converted.rows.length,
        truncated: converted.truncated,
        durationMs: performance.now() - startedAt,
        mode: analysis.mode,
      }
    } catch (error) {
      if (error instanceof SqliteSqlValidationError || error instanceof StorageError) throw error
      throw error
    }
  }

  async exportResult(sql: string, format: ExportFormat, limit: number): Promise<Uint8Array> {
    const analysis = analyzeSqliteSql(sql)
    if (analysis.mode !== 'wrapped') {
      throw new SqliteSqlValidationError('Only SELECT-style query results can be exported.')
    }
    const boundedLimit = Math.min(MAX_SQL_RESULT_ROWS, Math.max(1, Math.floor(limit)))
    const bounded = buildBoundedSqliteQuery(analysis, boundedLimit)
    const data = await this.request<{ result: SqliteRawResult }>({
      type: 'query',
      sql: bounded,
      maxRows: boundedLimit + 1,
      maxColumns: MAX_SQL_RESULT_COLUMNS,
      maxTextBytes: 64 * 1024 * 1024,
    })
    const names = uniqueColumnNames(data.result.columnNames)
    const rows = data.result.rows
      .slice(0, boundedLimit)
      .map(row => row.map(normalizeRawValue))
    if (format === 'csv') return encodeCsv(names, rows)
    if (format === 'json') return encodeJson(names, rows)
    return encodeParquet(names, rows)
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.activeTable = null
    this.workerPromise = null
    const worker = this.worker
    this.worker = null
    if (worker) worker.terminate()
    const pending = [...this.pending.values()]
    this.pending.clear()
    for (const entry of pending) {
      entry.cleanup?.()
      entry.reject(new StorageError('closed', 'The SQLite engine has been closed.'))
    }
  }

  private async ensureReady(): Promise<void> {
    if (this.closed) throw new StorageError('closed', 'The SQLite engine has been closed.')
    if (!this.workerPromise) {
      const promise = this.spawnWorker().then(async () => {
        if (this.closed) throw new StorageError('closed', 'The SQLite engine has been closed.')
        if (this.activeTable) {
          await this.postRequest({ type: 'select-table', table: this.activeTable })
        }
      })
      this.workerPromise = promise
      promise.catch(() => {
        if (this.workerPromise === promise) this.workerPromise = null
      })
    }
    await this.workerPromise
  }

  private spawnWorker(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let worker: Worker
      try {
        worker = new Worker(new URL('../../workers/sqlite.worker.ts', import.meta.url), {
          type: 'module',
          name: 'parquetcat-sqlite',
        })
      } catch (error) {
        reject(error)
        return
      }
      this.worker = worker
      worker.onmessage = event => this.handleMessage(event.data as SqliteWorkerResponse)
      worker.onerror = event => {
        event.preventDefault()
        this.failWorker('The SQLite worker stopped unexpectedly.')
      }
      worker.onmessageerror = () => this.failWorker('The SQLite worker returned an unreadable message.')
      const id = this.nextId++
      this.pending.set(id, {
        resolve: () => resolve(),
        reject,
      })
      try {
        const message: SqliteWorkerRequest = { type: 'open', id, bytes: this.bytes }
        worker.postMessage(message)
      } catch (error) {
        this.pending.delete(id)
        this.failWorker('The SQLite worker could not be started.')
        reject(error)
      }
    })
  }

  private request<T>(payload: RequestPayload, options: RequestOptions = {}): Promise<T> {
    if (options.signal?.aborted) {
      return Promise.reject(new StorageError('aborted', 'The operation was cancelled.'))
    }
    return this.ensureReady().then(() => {
      if (this.closed) throw new StorageError('closed', 'The SQLite engine has been closed.')
      if (options.signal?.aborted) {
        throw new StorageError('aborted', 'The operation was cancelled.')
      }
      return this.postRequest<T>(payload, options)
    })
  }

  private postRequest<T>(payload: RequestPayload, options: RequestOptions = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const id = this.nextId++
        const onAbort = () => {
          const pending = this.pending.get(id)
          if (!pending) return
          this.pending.delete(id)
          pending.cleanup?.()
          if (options.cancelWorkerOnAbort) {
            this.terminateWorker('aborted', 'The SQLite operation was cancelled.')
          }
          pending.reject(new StorageError('aborted', 'The SQLite operation was cancelled.'))
        }
        const cleanup = () => options.signal?.removeEventListener('abort', onAbort)
        if (options.signal) options.signal.addEventListener('abort', onAbort, { once: true })
        this.pending.set(id, {
          resolve: value => {
            cleanup()
            resolve(value as T)
          },
          reject: error => {
            cleanup()
            reject(error)
          },
          cleanup,
        })
      try {
        const message = { ...payload, id } as SqliteWorkerRequest
        this.worker?.postMessage(message)
      } catch (error) {
        this.pending.delete(id)
        cleanup()
        reject(error)
      }
    })
  }

  private handleMessage(message: SqliteWorkerResponse): void {
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    if (message.ok) {
      pending.resolve(message.data)
      return
    }
    const code = message.error.code
    const error =
      code === 'resource-limit' || code === 'invalid-argument' || code === 'unsupported'
        ? new StorageError(code, message.error.message)
        : new Error(message.error.message)
    pending.reject(error)
  }

  private failWorker(message: string): void {
    this.workerPromise = null
    const worker = this.worker
    this.worker = null
    if (worker) worker.terminate()
    const pending = [...this.pending.values()]
    this.pending.clear()
    for (const entry of pending) entry.reject(new StorageError('unknown', message))
  }

  private terminateWorker(code: 'aborted' | 'closed', message: string): void {
    this.workerPromise = null
    const worker = this.worker
    this.worker = null
    if (worker) worker.terminate()
    const pending = [...this.pending.values()]
    this.pending.clear()
    for (const entry of pending) entry.reject(new StorageError(code, message))
  }
}
