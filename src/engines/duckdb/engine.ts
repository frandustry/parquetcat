import * as duckdb from '@duckdb/duckdb-wasm'
import type { Field } from 'apache-arrow'
import ehWorkerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url'
import { loadDuckDbWasm } from './assets.js'
import type { Cell } from '../parquet/types.js'
import { StorageError } from '../../storage/types.js'
import {
  analyzeSql,
  buildBoundedQuery,
  buildExportQuery,
  SqlValidationError,
  type AnalyzedSql,
} from './sql.js'
import { formatSqlCell, sqlColumnType } from './format.js'

const MAX_SQL_RESULT_ROWS = 5000
const MAX_SQL_RESULT_COLUMNS = 500
const MAX_SQL_RESULT_TEXT_BYTES = 32 * 1024 * 1024
const DUCKDB_RUNTIME_VERSION = 'v1.4.3'

export interface SqlColumn {
  name: string
  key: string
  type: string
  nullable: boolean
}

export interface SqlResult {
  columns: SqlColumn[]
  rows: Record<string, Cell>[]
  rowCount: number
  truncated: boolean
  durationMs: number
  mode: AnalyzedSql['mode']
}

export interface SqlQueryOptions {
  limit: number
  signal?: AbortSignal
}

export type ExportFormat = 'csv' | 'json' | 'parquet'

export class DuckDbEngine {
  private db: duckdb.AsyncDuckDB | null = null
  private connection: duckdb.AsyncDuckDBConnection | null = null
  private initPromise: Promise<void> | null = null
  private registeredFile: string | null = null
  private datasetReady = false
  private runtimeVersion: string | null = null
  private closed = false
  private activeReader: { cancel: () => Promise<void> } | null = null

  async initialize(): Promise<void> {
    if (this.closed) throw new Error('The SQL engine has been closed.')
    if (this.connection) return
    if (this.initPromise) return this.initPromise
    this.initPromise = this.initializeInternal()
    try {
      await this.initPromise
    } catch (error) {
      this.initPromise = null
      throw error
    }
  }

  private async initializeInternal(): Promise<void> {
    if (typeof Worker === 'undefined') {
      throw new Error('DuckDB-Wasm requires a browser with Web Workers.')
    }
    const features = await duckdb.getPlatformFeatures()
    if (!features.wasmExceptions) {
      throw new Error(
        'This browser lacks WebAssembly exception handling, which DuckDB-Wasm requires. Use a current browser.',
      )
    }
    const wasm = await loadDuckDbWasm()
    const worker = new Worker(ehWorkerUrl)
    const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker)
    let connection: duckdb.AsyncDuckDBConnection | null = null
    try {
      await db.instantiate(wasm.url, null)
      wasm.revoke()
      await db.open({
        query: {
          castBigIntToDouble: false,
          castDecimalToDouble: false,
          castTimestampToDate: false,
          castDurationToTime64: true,
          queryPollingInterval: 100,
        },
        // The standard conversion preserves BigInt, decimal objects and Bool.
        // The alternate "lossless" bridge in 1.32.0 returns booleans as raw
        // bitmap bytes and timestamps as Date64 milliseconds.
        arrowLosslessConversion: false,
        allowUnsignedExtensions: false,
      })
      connection = await db.connect()
      const version = await db.getVersion()
      if (!version.startsWith(DUCKDB_RUNTIME_VERSION)) {
        throw new Error(
          `DuckDB runtime ${version} does not match the vendored ${DUCKDB_RUNTIME_VERSION} extensions. Rebuild with matching extension assets.`,
        )
      }
      await connection.query(
        'SET autoinstall_known_extensions = false;' +
          ' SET autoload_known_extensions = false;' +
          " SET disabled_filesystems = 'HTTPFileSystem';",
      )
      await this.loadParquetExtension(connection)
      if (this.closed) {
        throw new Error('The SQL engine was closed during initialization.')
      }
      this.db = db
      this.connection = connection
      this.runtimeVersion = version
    } catch (error) {
      wasm.revoke()
      await connection?.close().catch(() => undefined)
      await db.terminate().catch(() => undefined)
      throw error
    }
  }

  /**
   * Load the official, signed wasm_eh Parquet extension from this origin.
   * The static deployment mirrors DuckDB's extension repository layout under
   * /extension-repository, so no extension CDN or auto-install is required.
   */
  private async loadParquetExtension(
    connection: duckdb.AsyncDuckDBConnection,
  ): Promise<void> {
    const base = new URL(import.meta.env.BASE_URL, window.location.origin)
    const repository = new URL('extension-repository', base)
    if (repository.origin !== window.location.origin || repository.href.includes("'")) {
      throw new Error('The extension repository must be same-origin.')
    }
    const repositoryUrl = repository.toString().replace(/\/$/, '')
    await connection.query(
      `SET custom_extension_repository = '${repositoryUrl}';` +
        ` LOAD parquet; LOAD json;`,
    )
  }


  getVersion(): string | null {
    return this.runtimeVersion
  }

  isReady(): boolean {
    return this.connection !== null && this.datasetReady
  }

  /**
   * Registers a local File handle. DuckDB's own worker reads this file, not the
   * ParquetCat range cache, so it does not appear in range diagnostics.
   */
  async loadLocalFile(file: File): Promise<void> {
    await this.initialize()
    const db = this.requireDb()
    await this.clearDataset()
    const name = `parquetcat-local-${crypto.randomUUID()}.parquet`
    await db.registerFileHandle(
      name,
      file,
      duckdb.DuckDBDataProtocol.BROWSER_FILEREADER,
      true,
    )
    this.registeredFile = name
    await this.createView(name)
  }

  /**
   * Registers an explicitly loaded Drive snapshot in DuckDB's virtual FS.
   * The caller has already disclosed the byte size and obtained consent.
   */
  async loadSnapshot(bytes: Uint8Array): Promise<void> {
    await this.initialize()
    const db = this.requireDb()
    await this.clearDataset()
    const name = `parquetcat-snapshot-${crypto.randomUUID()}.parquet`
    const exact = new Uint8Array(bytes.byteLength)
    exact.set(bytes)
    await db.registerFileBuffer(name, exact)
    this.registeredFile = name
    await this.createView(name)
  }

  private async createView(fileName: string): Promise<void> {
    const connection = this.requireConnection()
    await connection.query(
      `CREATE OR REPLACE VIEW dataset AS SELECT * FROM read_parquet('${fileName.replace(/'/g, "''")}')`,
    )
    this.datasetReady = true
  }

  async discardDataset(): Promise<void> {
    await this.clearDataset()
  }

  private async clearDataset(): Promise<void> {
    const connection = this.connection
    if (connection) {
      await connection.query('DROP VIEW IF EXISTS dataset').catch(() => undefined)
    }
    if (this.registeredFile && this.db) {
      await this.db.dropFile(this.registeredFile).catch(() => undefined)
    }
    this.registeredFile = null
    this.datasetReady = false
  }

  async run(sql: string, options: SqlQueryOptions): Promise<SqlResult> {
    const analysis = analyzeSql(sql)
    const limit = Math.min(MAX_SQL_RESULT_ROWS, Math.max(1, Math.floor(options.limit)))
    await this.initialize()
    if (!this.datasetReady) {
      throw new SqlValidationError('Load the dataset into DuckDB before running a query.')
    }
    if (options.signal?.aborted) throw new StorageError('aborted', 'The query was cancelled.')
    const connection = this.requireConnection()
    const boundedSql = buildBoundedQuery(analysis, limit)
    const startedAt = performance.now()
    let cancelled = false

    const onAbort = () => {
      cancelled = true
      void connection.cancelSent().catch(() => undefined)
      void this.activeReader?.cancel().catch(() => undefined)
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    let reader: Awaited<ReturnType<duckdb.AsyncDuckDBConnection['send']>> | null = null
    try {
      reader = await connection.send(boundedSql, true)
      this.activeReader = reader
      await reader.open()
      if (options.signal?.aborted) {
        await reader.cancel().catch(() => undefined)
        throw new StorageError('aborted', 'The query was cancelled.')
      }
      const fields = reader.schema.fields
      if (fields.length > MAX_SQL_RESULT_COLUMNS) {
        await reader.cancel().catch(() => undefined)
        await connection.cancelSent().catch(() => undefined)
        throw new StorageError(
          'resource-limit',
          `The result has ${fields.length} columns, above the ${MAX_SQL_RESULT_COLUMNS}-column safety limit.`,
        )
      }
      const names = uniqueColumnNames(fields.map(field => field.name))
      const columns: SqlColumn[] = fields.map((field, index) => ({
        name: names[index] ?? field.name,
        key: names[index] ?? field.name,
        type: sqlColumnType(field),
        nullable: field.nullable,
      }))
      const rows: Record<string, Cell>[] = []
      let truncated = false
      let textBytes = 0

      for await (const batch of reader) {
        if (options.signal?.aborted) throw new StorageError('aborted', 'The query was cancelled.')
        for (let rowIndex = 0; rowIndex < batch.numRows; rowIndex += 1) {
          if (rows.length >= limit) {
            truncated = true
            await reader.cancel().catch(() => undefined)
            await connection.cancelSent().catch(() => undefined)
            break
          }
          const row: Record<string, Cell> = {}
          for (let columnIndex = 0; columnIndex < fields.length; columnIndex += 1) {
            const field = fields[columnIndex]
            const key = names[columnIndex]
            if (!field || !key) continue
            const vector = batch.getChildAt(columnIndex)
            const cell: Cell = vector ? formatSqlCell(vector.get(rowIndex), field) : { kind: 'null' }
            row[key] = cell
            textBytes += cell.kind === 'null' ? 0 : cell.copyValue.length + cell.text.length
            if ('detail' in cell && cell.detail) textBytes += cell.detail.length
          }
          if (textBytes > MAX_SQL_RESULT_TEXT_BYTES) {
            await reader.cancel().catch(() => undefined)
            await connection.cancelSent().catch(() => undefined)
            throw new StorageError(
              'resource-limit',
              'The result is too large to display safely. Reduce the result limit or select fewer columns.',
            )
          }
          rows.push(row)
        }
        if (truncated) break
      }

      if (cancelled || options.signal?.aborted) {
        throw new StorageError('aborted', 'The query was cancelled.')
      }
      return {
        columns,
        rows,
        rowCount: rows.length,
        truncated,
        durationMs: performance.now() - startedAt,
        mode: analysis.mode,
      }
    } catch (error) {
      if (cancelled || options.signal?.aborted || (error instanceof StorageError && error.code === 'aborted')) {
        throw new StorageError('aborted', 'The query was cancelled.')
      }
      if (error instanceof SqlValidationError || error instanceof StorageError) throw error
      throw new Error(friendlyDuckDbError(error), { cause: error })
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
      this.activeReader = null
      void reader?.cancel().catch(() => undefined)
    }
  }

  async exportResult(
    sql: string,
    format: ExportFormat,
    limit: number,
  ): Promise<Uint8Array> {
    const analysis = analyzeSql(sql)
    if (analysis.mode !== 'wrapped') {
      throw new SqlValidationError('Only SELECT-style query results can be exported.')
    }
    const boundedLimit = Math.min(MAX_SQL_RESULT_ROWS, Math.max(1, Math.floor(limit)))
    await this.initialize()
    if (!this.datasetReady) {
      throw new SqlValidationError('Load the dataset before exporting.')
    }
    const connection = this.requireConnection()
    const db = this.requireDb()
    const output = `parquetcat-export-${crypto.randomUUID()}.${format === 'parquet' ? 'parquet' : format}`
    const query = buildExportQuery(analysis, boundedLimit)
    const formatClause =
      format === 'csv'
        ? 'FORMAT CSV, HEADER true'
        : format === 'json'
          ? 'FORMAT JSON, ARRAY true'
          : 'FORMAT PARQUET, COMPRESSION ZSTD'
    try {
      await connection.query(`COPY (\n${query}\n) TO '${output}' (${formatClause})`)
      return await db.copyFileToBuffer(output)
    } finally {
      await db.dropFile(output).catch(() => undefined)
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    try {
      this.activeReader?.cancel()
    } catch {
      // ignore
    }
    await this.clearDataset().catch(() => undefined)
    await this.connection?.close().catch(() => undefined)
    await this.db?.terminate().catch(() => undefined)
    this.connection = null
    this.db = null
  }

  private requireDb(): duckdb.AsyncDuckDB {
    if (!this.db) throw new Error('DuckDB is not initialized.')
    return this.db
  }

  private requireConnection(): duckdb.AsyncDuckDBConnection {
    if (!this.connection) throw new Error('DuckDB is not connected.')
    return this.connection
  }
}

function uniqueColumnNames(names: string[]): string[] {
  const used = new Map<string, number>()
  return names.map((name, index) => {
    const count = used.get(name) ?? 0
    used.set(name, count + 1)
    return count === 0 ? name : `${name} (${index + 1})`
  })
}

function friendlyDuckDbError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/out of memory|oom/i.test(message)) {
    return 'DuckDB ran out of memory. Reduce the query scope or load a smaller snapshot.'
  }
  if (/permission|not implemented|network|cors|failed to fetch/i.test(message)) {
    return `${message.slice(0, 800)} External network access is restricted by ParquetCat.`
  }
  return message.slice(0, 1000) || 'The SQL query failed.'
}

export type { Field }
