import type { PreviewRequest, PreviewResult } from '../parquet/types.js'
import type { SqlExecutionEngine, SqlEngineKind } from '../sql/types.js'
import type { DatasetTable, TabularColumn } from './types.js'

export interface TabularBackend {
  readonly engineKind: SqlEngineKind
  readonly engineLabel: string
  readonly sqlEngine: SqlExecutionEngine
  readonly attachedAs: string | null
  listTables(): DatasetTable[]
  getActiveTable(): DatasetTable | null
  selectTable(tableId: string): Promise<void>
  describeActiveTable(): Promise<TabularColumn[]>
  countActiveRows(): Promise<bigint>
  previewActive(request: PreviewRequest, availableRows: bigint): Promise<PreviewResult>
  cancel(): void
  close(): Promise<void>
}
