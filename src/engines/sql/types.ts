import type { Cell } from '../parquet/types.js'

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
  /** wrapped = SELECT-style result that may be exported; direct = DESCRIBE/SHOW/EXPLAIN/PRAGMA. */
  mode: 'wrapped' | 'direct'
}

export interface SqlQueryOptions {
  limit: number
  signal?: AbortSignal
}

export type ExportFormat = 'csv' | 'json' | 'parquet'
export type SqlEngineKind = 'duckdb' | 'sqlite'

export interface SqlExecutionEngine {
  run(sql: string, options: SqlQueryOptions): Promise<SqlResult>
  exportResult(sql: string, format: ExportFormat, limit: number): Promise<Uint8Array>
}
