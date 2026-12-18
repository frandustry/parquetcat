import { StorageError } from '../../storage/types.js'
import type { PreviewRequest, PreviewResult } from '../parquet/types.js'
import type { SqlExecutionEngine, SqlEngineKind } from '../sql/types.js'
import type { DatasetTable, TabularColumn } from './types.js'
import type { TabularBackend } from './backend.js'
import { DuckDbEngine, type TabularLoadOptions } from '../duckdb/engine.js'

export class DuckDbTabularBackend implements TabularBackend {
  readonly engineKind: SqlEngineKind = 'duckdb'
  readonly engineLabel = 'DuckDB-Wasm'
  readonly sqlEngine: SqlExecutionEngine
  readonly attachedAs: string | null
  private readonly engine: DuckDbEngine

  constructor(engine: DuckDbEngine, format: string) {
    this.engine = engine
    this.sqlEngine = engine
    this.attachedAs = format === 'duckdb' ? 'source_db' : null
  }

  listTables(): DatasetTable[] {
    return this.engine.getTabularTables()
  }

  getActiveTable(): DatasetTable | null {
    return this.engine.getActiveTabularTable()
  }

  async selectTable(tableId: string): Promise<void> {
    await this.engine.selectTabularTable(tableId)
  }

  describeActiveTable(): Promise<TabularColumn[]> {
    return this.engine.describeActiveTable()
  }

  countActiveRows(): Promise<bigint> {
    return this.engine.countActiveRows()
  }

  previewActive(request: PreviewRequest, availableRows: bigint): Promise<PreviewResult> {
    return this.engine.previewTabular(request, availableRows)
  }

  cancel(): void {
    // DuckDB connection queries are short and bounded; the UI discards stale responses.
  }

  async close(): Promise<void> {
    await this.engine.close()
  }
}

export type TabularSourceInput =
  | { kind: 'local'; file: File }
  | { kind: 'snapshot'; bytes: Uint8Array }

export async function createDuckDbTabularBackend(
  source: TabularSourceInput,
  options: TabularLoadOptions,
): Promise<DuckDbTabularBackend> {
  const engine = new DuckDbEngine()
  try {
    if (source.kind === 'local') {
      await engine.loadTabularLocalFile(source.file, options)
    } else {
      await engine.loadTabularSnapshot(source.bytes, options)
    }
    return new DuckDbTabularBackend(engine, options.format)
  } catch (error) {
    await engine.close().catch(() => undefined)
    const message = error instanceof Error ? error.message : String(error)
    if (/Invalid unicode|not latin-1 encoded/i.test(message)) {
      throw new StorageError(
        'unsupported',
        'This CSV/TSV file could not be decoded as UTF-8, UTF-16LE or Latin-1. Convert it to UTF-8 and try again.',
        { cause: error },
      )
    }
    throw error
  }
}
