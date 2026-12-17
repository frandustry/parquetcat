export interface SqliteTableRecord {
  name: string
  kind: 'table' | 'view'
}

export interface SqliteColumnRecord {
  name: string
  type: string
  nullable: boolean
  primaryKey: boolean
}

export interface SqliteRawResult {
  columnNames: string[]
  rows: unknown[][]
  truncated: boolean
}

export type SqliteWorkerRequest =
  | { type: 'open'; id: number; bytes: Uint8Array }
  | { type: 'list-tables'; id: number }
  | { type: 'describe'; id: number; table: string }
  | { type: 'count'; id: number; table: string }
  | { type: 'select-table'; id: number; table: string }
  | {
      type: 'preview'
      id: number
      table: string
      columns: string[]
      offset: number
      limit: number
    }
  | {
      type: 'query'
      id: number
      sql: string
      maxRows: number
      maxColumns: number
      maxTextBytes: number
    }
  | { type: 'close'; id: number }

export interface SqliteWorkerSuccess {
  id: number
  ok: true
  data?: unknown
}

export interface SqliteWorkerFailure {
  id: number
  ok: false
  error: {
    code: 'invalid-argument' | 'resource-limit' | 'unsupported' | 'unknown'
    message: string
  }
}

export type SqliteWorkerResponse = SqliteWorkerSuccess | SqliteWorkerFailure
