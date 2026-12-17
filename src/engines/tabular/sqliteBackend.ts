import { StorageError } from '../../storage/types.js'
import type { PreviewRequest, PreviewResult } from '../parquet/types.js'
import type { SqlExecutionEngine, SqlEngineKind } from '../sql/types.js'
import { SqliteEngine } from '../sqlite/engine.js'
import type { DatasetTable, TabularColumn } from './types.js'
import type { TabularBackend } from './backend.js'

export class SqliteTabularBackend implements TabularBackend {
  readonly engineKind: SqlEngineKind = 'sqlite'
  readonly engineLabel = 'SQLite · sql.js'
  readonly sqlEngine: SqlExecutionEngine
  readonly attachedAs = null
  private readonly engine: SqliteEngine
  private readonly tables: DatasetTable[]
  private active: DatasetTable | null = null
  private schema: TabularColumn[] | null = null

  constructor(engine: SqliteEngine, tables: DatasetTable[]) {
    this.engine = engine
    this.sqlEngine = engine
    this.tables = tables
  }

  listTables(): DatasetTable[] {
    return this.tables
  }

  getActiveTable(): DatasetTable | null {
    return this.active
  }

  async selectTable(tableId: string): Promise<void> {
    const table = this.tables.find(candidate => candidate.id === tableId)
    if (!table) throw new Error('The selected SQLite table is not available.')
    await this.engine.selectTable(table.name)
    this.active = table
    this.schema = null
  }

  async describeActiveTable(): Promise<TabularColumn[]> {
    if (!this.active) throw new Error('Select a SQLite table first.')
    const columns = await this.engine.describeTable(this.active.name)
    this.schema = columns
    return columns
  }

  async countActiveRows(): Promise<bigint> {
    if (!this.active) throw new Error('Select a SQLite table first.')
    return this.engine.countRows(this.active.name)
  }

  async previewActive(request: PreviewRequest, availableRows: bigint): Promise<PreviewResult> {
    if (!this.active) throw new Error('Select a SQLite table first.')
    const schema = this.schema ?? (await this.describeActiveTable())
    return this.engine.previewTable(this.active.name, request, availableRows, schema)
  }

  cancel(): void {
    // Preview requests are short; SQL cancellation is handled by the query AbortSignal.
  }

  async close(): Promise<void> {
    await this.engine.close()
  }
}

export async function createSqliteTabularBackend(
  bytes: Uint8Array,
): Promise<SqliteTabularBackend> {
  const engine = new SqliteEngine(bytes)
  try {
    const tables = await engine.listTables()
    if (tables.length === 0) {
      throw new StorageError(
        'unsupported',
        'This SQLite database does not contain any user tables or views.',
      )
    }
    const backend = new SqliteTabularBackend(engine, tables)
    await backend.selectTable(tables[0]!.id)
    return backend
  } catch (error) {
    await engine.close().catch(() => undefined)
    throw error
  }
}
