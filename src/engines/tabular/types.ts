export type DatasetFormat =
  | 'parquet'
  | 'csv'
  | 'tsv'
  | 'json'
  | 'ndjson'
  | 'xlsx'
  | 'sqlite'
  | 'duckdb'

export type TabularFormat = Exclude<DatasetFormat, 'parquet'>

export interface TabularColumn {
  name: string
  type: string
  nullable: boolean
}

export type DatasetTableKind = 'table' | 'view' | 'sheet' | 'file'

export interface DatasetTable {
  /** Stable selector used by a session/engine. */
  id: string
  /** Raw table or sheet name. */
  name: string
  /** Human-readable label shown in the table picker. */
  label: string
  kind: DatasetTableKind
  schema?: string
}

export interface TabularDatasetInfo {
  /** Discriminant distinguishing tabular formats from the Parquet metadata shape. */
  kind: 'tabular'
  format: TabularFormat
  formatLabel: string
  fileSize: number
  numRows: bigint
  topLevelColumnCount: number
  leafColumnCount: number
  columns: TabularColumn[]
  tables: DatasetTable[]
  activeTable: DatasetTable | null
  engine: 'duckdb' | 'sqlite' | 'stream'
  engineLabel: string
  /** True when numRows is an exact total; false for a partial streaming preview. */
  rowCountKnown: boolean
  warnings: string[]
  /** For DuckDB-backed sources, the attached database alias when multi-table. */
  attachedAs: string | null
}
