import * as duckdb from '@duckdb/duckdb-wasm'
import { Type, type Field } from 'apache-arrow'
import ehWorkerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url'
import { loadDuckDbWasm } from './assets.js'
import type { Cell, PreviewColumnType, PreviewRequest, PreviewResult } from '../parquet/types.js'
import type { DatasetTable, TabularColumn, TabularFormat } from '../tabular/types.js'
import type { TextEncoding } from '../tabular/encoding.js'
import type {
  ExportFormat,
  SqlColumn,
  SqlExecutionEngine,
  SqlQueryOptions,
  SqlResult,
} from '../sql/types.js'
import { StorageError } from '../../storage/types.js'
import { analyzeSql, buildBoundedQuery, buildExportQuery, SqlValidationError } from './sql.js'
import { formatSqlCell, sqlColumnType } from './format.js'

const MAX_SQL_RESULT_ROWS = 5000
const MAX_SQL_RESULT_COLUMNS = 500
const MAX_SQL_RESULT_TEXT_BYTES = 32 * 1024 * 1024
const MAX_PREVIEW_ROWS = 500
const MAX_PREVIEW_COLUMNS = 500
const DUCKDB_RUNTIME_VERSION = 'v1.4.3'

export type DuckDbExtension = 'parquet' | 'json' | 'excel'
const DEFAULT_EXTENSIONS: readonly DuckDbExtension[] = ['parquet', 'json']
const EXTENSION_FILES: Record<DuckDbExtension, string> = {
  parquet: 'parquet.duckdb_extension.wasm',
  json: 'json.duckdb_extension.wasm',
  excel: 'excel.duckdb_extension.wasm',
}

interface TabularSourceState {
  format: TabularFormat
  path: string
  tables: DatasetTable[]
  active: DatasetTable | null
  attachedAlias: string | null
  encoding: TextEncoding
}

export interface TabularLoadOptions {
  format: TabularFormat
  /** Sheet names for .xlsx workbooks, in workbook order. */
  sheetNames?: string[]
  /** Detected text encoding for CSV/TSV (default UTF-8). */
  encoding?: TextEncoding
}

export class DuckDbEngine implements SqlExecutionEngine {
  private db: duckdb.AsyncDuckDB | null = null
  private connection: duckdb.AsyncDuckDBConnection | null = null
  private initPromise: Promise<void> | null = null
  private registeredFile: string | null = null
  private datasetReady = false
  private runtimeVersion: string | null = null
  private closed = false
  private activeReader: { cancel: () => Promise<void> } | null = null
  private loadedExtensions = new Set<DuckDbExtension>()
  private tabular: TabularSourceState | null = null

  async initialize(extensions: readonly DuckDbExtension[] = DEFAULT_EXTENSIONS): Promise<void> {
    if (this.closed) throw new Error('The SQL engine has been closed.')
    if (this.connection) {
      await this.ensureExtensions(extensions)
      return
    }
    if (this.initPromise) {
      await this.initPromise
      if (this.closed) throw new Error('The SQL engine has been closed.')
      await this.ensureExtensions(extensions)
      return
    }
    this.initPromise = this.initializeInternal(extensions)
    try {
      await this.initPromise
    } catch (error) {
      this.initPromise = null
      throw error
    }
    await this.ensureExtensions(extensions)
  }

  private async initializeInternal(extensions: readonly DuckDbExtension[]): Promise<void> {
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
      await this.loadExtensions(connection, extensions)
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
   * Load official, signed wasm_eh extensions from this origin. The static
   * deployment mirrors DuckDB's extension repository layout under
   * /extension-repository, so no extension CDN or auto-install is required.
   */
  private async loadExtensions(
    connection: duckdb.AsyncDuckDBConnection,
    extensions: readonly DuckDbExtension[],
  ): Promise<void> {
    const missing = extensions.filter(extension => !this.loadedExtensions.has(extension))
    if (missing.length === 0) return
    const base = new URL(import.meta.env.BASE_URL, window.location.origin)
    const repository = new URL('extension-repository', base)
    if (repository.origin !== window.location.origin || repository.href.includes("'")) {
      throw new Error('The extension repository must be same-origin.')
    }
    const repositoryUrl = repository.toString().replace(/\/$/, '')
    const statements: string[] = [`SET custom_extension_repository = '${repositoryUrl}';`]
    for (const extension of missing) {
      if (!(extension in EXTENSION_FILES)) {
        throw new Error(`Unsupported DuckDB extension: ${String(extension)}`)
      }
      statements.push(`LOAD ${extension};`)
    }
    await connection.query(statements.join(' '))
    for (const extension of missing) this.loadedExtensions.add(extension)
  }

  private async ensureExtensions(extensions: readonly DuckDbExtension[]): Promise<void> {
    await this.loadExtensions(this.requireConnection(), extensions)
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

  /** Load a non-Parquet local file for viewing and SQL. */
  async loadTabularLocalFile(file: File, options: TabularLoadOptions): Promise<DatasetTable[]> {
    await this.clearDataset()
    await this.initialize(extensionsForFormat(options.format))
    const db = this.requireDb()
    const path = `parquetcat-${crypto.randomUUID()}.${tabularExtension(options.format)}`
    await db.registerFileHandle(path, file, duckdb.DuckDBDataProtocol.BROWSER_FILEREADER, true)
    this.registeredFile = path
    return this.setupTabularSource(path, options)
  }

  /**
   * Register a full imported snapshot (for Drive files or local SQLite bytes)
   * and prepare a table view. Caller has checked the snapshot cap.
   */
  async loadTabularSnapshot(
    bytes: Uint8Array,
    options: TabularLoadOptions,
  ): Promise<DatasetTable[]> {
    await this.clearDataset()
    await this.initialize(extensionsForFormat(options.format))
    const db = this.requireDb()
    const path = `parquetcat-${crypto.randomUUID()}.${tabularExtension(options.format)}`
    const exact = new Uint8Array(bytes.byteLength)
    exact.set(bytes)
    await db.registerFileBuffer(path, exact)
    this.registeredFile = path
    return this.setupTabularSource(path, options)
  }

  private async setupTabularSource(
    path: string,
    options: TabularLoadOptions,
  ): Promise<DatasetTable[]> {
    const connection = this.requireConnection()
    const escapedPath = sqlString(path)
    let tables: DatasetTable[]
    let attachedAlias: string | null = null
    if (options.format === 'duckdb') {
      attachedAlias = 'source_db'
      await connection.query(`ATTACH '${escapedPath}' AS ${attachedAlias} (READ_ONLY)`)
      tables = await this.listAttachedDuckDbTables(connection, attachedAlias)
      if (tables.length === 0) {
        throw new Error('This DuckDB database does not contain any user tables or views.')
      }
    } else if (options.format === 'xlsx') {
      const sheets = options.sheetNames?.filter(Boolean) ?? []
      if (sheets.length === 0) {
        throw new Error('No worksheets were found in this Excel workbook.')
      }
      tables = sheets.map(sheet => ({
        id: sheet,
        name: sheet,
        label: sheet,
        kind: 'sheet' as const,
      }))
    } else {
      const label =
        options.format === 'csv'
          ? 'CSV data'
          : options.format === 'tsv'
            ? 'TSV data'
            : options.format === 'json'
              ? 'JSON data'
              : 'NDJSON data'
      tables = [{ id: 'data', name: 'data', label, kind: 'file' }]
    }

    this.tabular = {
      format: options.format,
      path,
      tables,
      active: null,
      attachedAlias,
      encoding: options.encoding ?? 'utf-8',
    }
    await this.selectTabularTable(tables[0]!.id)
    return tables
  }

  private async listAttachedDuckDbTables(
    connection: duckdb.AsyncDuckDBConnection,
    alias: string,
  ): Promise<DatasetTable[]> {
    const tableResult = await connection.query(
      `SELECT schema_name, table_name FROM duckdb_tables() ` +
        `WHERE database_name = '${sqlString(alias)}' AND NOT internal ` +
        `ORDER BY schema_name, table_name`,
    )
    const viewResult = await connection.query(
      `SELECT schema_name, view_name FROM duckdb_views() ` +
        `WHERE database_name = '${sqlString(alias)}' AND NOT internal ` +
        `AND temporary = false ORDER BY schema_name, view_name`,
    )
    const tables: DatasetTable[] = []
    for (const row of tableResult.toArray()) {
      const schema = stringCell(row, 'schema_name') ?? 'main'
      const name = stringCell(row, 'table_name')
      if (!name) continue
      tables.push({
        id: `${schema}.${name}`,
        name,
        label: schema === 'main' ? name : `${schema}.${name}`,
        kind: 'table',
        schema,
      })
    }
    for (const row of viewResult.toArray()) {
      const schema = stringCell(row, 'schema_name') ?? 'main'
      const name = stringCell(row, 'view_name')
      if (!name) continue
      tables.push({
        id: `${schema}.${name}`,
        name,
        label: schema === 'main' ? name : `${schema}.${name}`,
        kind: 'view',
        schema,
      })
    }
    return tables
  }

  getTabularTables(): DatasetTable[] {
    return this.tabular?.tables ?? []
  }

  getActiveTabularTable(): DatasetTable | null {
    return this.tabular?.active ?? null
  }

  async selectTabularTable(tableId: string): Promise<void> {
    const state = this.tabular
    if (!state) throw new Error('No tabular source is loaded.')
    const table = state.tables.find(candidate => candidate.id === tableId)
    if (!table) throw new Error('The selected table is not available.')
    const connection = this.requireConnection()
    const path = sqlString(state.path)
    let selectFrom: string
    if (state.format === 'duckdb') {
      const alias = state.attachedAlias ?? 'source_db'
      selectFrom = `${quoteIdent(alias)}.${quoteIdent(table.schema ?? 'main')}.${quoteIdent(table.name)}`
    } else if (state.format === 'xlsx') {
      selectFrom = `read_xlsx('${path}', sheet = '${sqlString(table.name)}')`
    } else if (state.format === 'csv' || state.format === 'tsv') {
      const options: string[] = []
      if (state.format === 'tsv') options.push(`delim='\\t'`)
      if (state.encoding !== 'utf-8') options.push(`encoding='${state.encoding}'`)
      selectFrom = `read_csv_auto('${path}'${options.length > 0 ? `, ${options.join(', ')}` : ''})`
    } else {
      selectFrom = `read_json_auto('${path}')`
    }
    await connection.query(`CREATE OR REPLACE VIEW dataset AS SELECT * FROM ${selectFrom}`)
    state.active = table
    this.datasetReady = true
  }

  async describeActiveTable(): Promise<TabularColumn[]> {
    const connection = this.requireConnection()
    const result = await connection.query('DESCRIBE SELECT * FROM dataset')
    const columns: TabularColumn[] = []
    for (const row of result.toArray()) {
      const name = stringCell(row, 'column_name')
      if (!name) continue
      columns.push({
        name,
        type: stringCell(row, 'column_type') ?? 'ANY',
        nullable: stringCell(row, 'null') !== 'NO',
      })
    }
    return columns
  }

  async countActiveRows(): Promise<bigint> {
    const connection = this.requireConnection()
    const result = await connection.query('SELECT COUNT(*) AS count FROM dataset')
    const row = result.toArray()[0] as unknown as Record<string, unknown> | undefined
    const value = row?.count
    if (typeof value === 'bigint') return value
    if (typeof value === 'number' && Number.isFinite(value)) return BigInt(Math.trunc(value))
    if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value)
    throw new Error('Could not count rows in this dataset.')
  }

  async previewTabular(
    request: PreviewRequest,
    availableRows: bigint,
  ): Promise<PreviewResult> {
    if (!this.datasetReady) throw new Error('Load a dataset before previewing it.')
    const offset = Number.isSafeInteger(request.offset) && request.offset >= 0 ? request.offset : -1
    const limit = Number.isSafeInteger(request.limit) ? request.limit : 0
    if (offset < 0 || limit < 1 || limit > MAX_PREVIEW_ROWS) {
      throw new StorageError('invalid-argument', 'Invalid preview range.')
    }
    if (request.columns.length < 1 || request.columns.length > MAX_PREVIEW_COLUMNS) {
      throw new StorageError('invalid-argument', 'Select a bounded set of columns to preview.')
    }
    const columns = request.columns.map(column => {
      if (typeof column !== 'string' || column.length === 0 || column.length > 1000) {
        throw new StorageError('invalid-argument', 'Invalid column name.')
      }
      return column
    })
    const connection = this.requireConnection()
    const select = columns.map(quoteIdent).join(', ')
    const result = await connection.query(
      `SELECT ${select} FROM dataset LIMIT ${limit} OFFSET ${offset}`,
    )
    const fields = result.schema.fields
    const names = fields.map(field => field.name)
    const previewColumns: PreviewColumnType[] = fields.map(field => ({
      name: field.name,
      physicalType: null,
      logicalType: sqlColumnType(field),
      convertedType: null,
      precision: null,
      scale: null,
      isDate:
        field.type.typeId === Type.Date ||
        field.type.typeId === Type.DateDay ||
        field.type.typeId === Type.DateMillisecond,
      isTimestamp:
        field.type.typeId === Type.Timestamp ||
        field.type.typeId === Type.TimestampSecond ||
        field.type.typeId === Type.TimestampMillisecond ||
        field.type.typeId === Type.TimestampMicrosecond ||
        field.type.typeId === Type.TimestampNanosecond,
      warning: null,
    }))
    const rows: Record<string, Cell>[] = []
    for (const row of result.toArray()) {
      const record: Record<string, Cell> = {}
      for (let index = 0; index < fields.length; index += 1) {
        const field = fields[index]
        const name = names[index]
        if (!field || !name) continue
        record[name] = formatSqlCell((row as Record<string, unknown>)[field.name], field)
      }
      rows.push(record)
    }
    const total = availableRows > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(availableRows)
    return {
      offset,
      availableRows,
      columnNames: columns,
      columns: previewColumns,
      rows,
      clamped: offset + limit > total,
      decodedBytes: 0,
    }
  }

  async discardDataset(): Promise<void> {
    await this.clearDataset()
  }

  private async clearDataset(): Promise<void> {
    const connection = this.connection
    if (connection) {
      await connection.query('DROP VIEW IF EXISTS dataset').catch(() => undefined)
      if (this.tabular?.attachedAlias) {
        await connection
          .query(`DETACH ${quoteIdent(this.tabular.attachedAlias)}`)
          .catch(() => undefined)
      }
    }
    if (this.registeredFile && this.db) {
      await this.db.dropFile(this.registeredFile).catch(() => undefined)
    }
    this.registeredFile = null
    this.tabular = null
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
    await this.initialize(format === 'parquet' ? ['parquet'] : [])
    if (!this.datasetReady) {
      throw new SqlValidationError('Load the dataset before exporting.')
    }
    if (format === 'parquet') await this.ensureExtensions(['parquet'])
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

function extensionsForFormat(format: TabularFormat): readonly DuckDbExtension[] {
  if (format === 'xlsx') return ['excel']
  if (format === 'json' || format === 'ndjson') return ['json']
  return []
}

function tabularExtension(format: TabularFormat): string {
  if (format === 'tsv') return 'tsv'
  if (format === 'ndjson') return 'ndjson'
  if (format === 'xlsx') return 'xlsx'
  if (format === 'duckdb') return 'duckdb'
  if (format === 'json') return 'json'
  return 'csv'
}

function sqlString(value: string): string {
  return value.replace(/'/g, "''")
}

function quoteIdent(value: string): string {
  return `"${value.replace(/"/g, '""')}"`
}

function stringCell(row: unknown, key: string): string | null {
  const value = (row as Record<string, unknown> | null)?.[key]
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return null
  return String(value)
}

export type { Field }
export type { ExportFormat, SqlColumn, SqlQueryOptions, SqlResult } from '../sql/types.js'
