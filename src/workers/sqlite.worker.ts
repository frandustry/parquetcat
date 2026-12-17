/// <reference lib="webworker" />
import initSqlJs, { type Database, type SqlJsStatic, type Statement } from 'sql.js'
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import type {
  SqliteColumnRecord,
  SqliteRawResult,
  SqliteTableRecord,
  SqliteWorkerRequest,
  SqliteWorkerResponse,
} from '../engines/sqlite/protocol.js'

let sqlPromise: Promise<SqlJsStatic> | null = null
let db: Database | null = null

function quoteIdent(value: string): string {
  return `"${value.replace(/"/g, '""')}"`
}

function loadSql(): Promise<SqlJsStatic> {
  if (!sqlPromise) sqlPromise = initSqlJs({ locateFile: () => wasmUrl })
  return sqlPromise
}

function requireDb(): Database {
  if (!db) throw new Error('SQLite database is not open.')
  return db
}

function setReadOnlyMode(enabled: boolean): void {
  requireDb().run(`PRAGMA query_only = ${enabled ? 'ON' : 'OFF'};`)
}

function readResult(
  stmt: Statement,
  maxRows: number,
  maxTextBytes: number,
): SqliteRawResult {
  const allColumnNames = stmt.getColumnNames()
  if (allColumnNames.length > 500) {
    throw Object.assign(new Error('The result has more than 500 columns.'), { code: 'resource-limit' })
  }
  const columnNames = allColumnNames
  const rows: unknown[][] = []
  let textBytes = 0
  let truncated = false
  while (stmt.step()) {
    if (rows.length >= maxRows) {
      truncated = true
      break
    }
    const row = stmt.get()
    const nextRow: unknown[] = row.map(value => {
      if (typeof value === 'string') {
        textBytes += value.length
        if (textBytes > maxTextBytes) {
          throw Object.assign(
            new Error('The result is too large to display safely. Reduce the result limit or select fewer columns.'),
            { code: 'resource-limit' },
          )
        }
        return value
      }
      if (value instanceof Uint8Array) {
        textBytes += value.byteLength
        if (textBytes > maxTextBytes) {
          throw Object.assign(
            new Error('The result is too large to display safely. Reduce the result limit or select fewer columns.'),
            { code: 'resource-limit' },
          )
        }
        return value
      }
      return value
    })
    rows.push(nextRow)
  }
  return { columnNames, rows, truncated }
}

function listTables(): SqliteTableRecord[] {
  const database = requireDb()
  const stmt = database.prepare(
    "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name",
  )
  const tables: SqliteTableRecord[] = []
  try {
    while (stmt.step()) {
      const row = stmt.get()
      const name = row[0]
      const kind = row[1]
      if (typeof name !== 'string' || (kind !== 'table' && kind !== 'view')) continue
      tables.push({ name, kind })
    }
  } finally {
    stmt.free()
  }
  return tables
}

function describeTable(table: string): SqliteColumnRecord[] {
  if (!listTables().some(candidate => candidate.name === table)) {
    throw new Error('The selected SQLite table is not available.')
  }
  const stmt = requireDb().prepare(`PRAGMA main.table_info(${quoteIdent(table)})`)
  const columns: SqliteColumnRecord[] = []
  try {
    while (stmt.step()) {
      const row = stmt.getAsObject() as Record<string, unknown>
      const name = row.name
      if (typeof name !== 'string') continue
      const declared = typeof row.type === 'string' && row.type.trim() ? row.type.trim() : 'ANY'
      columns.push({
        name,
        type: declared,
        nullable: row.notnull !== 1 && row.pk !== 1,
        primaryKey: row.pk === 1,
      })
    }
  } finally {
    stmt.free()
  }
  if (columns.length === 0) throw new Error('The selected SQLite table has no readable columns.')
  return columns
}

function countRows(table: string): string {
  const stmt = requireDb().prepare(`SELECT COUNT(*) FROM main.${quoteIdent(table)}`)
  try {
    if (!stmt.step()) return '0'
    const value: unknown = stmt.get()[0]
    if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
    if (typeof value === 'bigint') return value.toString()
    if (typeof value === 'string' && /^\d+$/.test(value)) return value
    return String(Math.max(0, Math.trunc(Number(value) || 0)))
  } finally {
    stmt.free()
  }
}

function selectTable(table: string): void {
  if (!listTables().some(candidate => candidate.name === table)) {
    throw new Error('The selected SQLite table is not available.')
  }
  const database = requireDb()
  setReadOnlyMode(false)
  try {
    database.run('DROP VIEW IF EXISTS temp.dataset;')
    database.run(`CREATE TEMP VIEW dataset AS SELECT * FROM main.${quoteIdent(table)};`)
  } finally {
    setReadOnlyMode(true)
  }
}

function previewTable(
  table: string,
  columns: string[],
  offset: number,
  limit: number,
): SqliteRawResult {
  if (!Array.isArray(columns) || columns.length === 0 || columns.length > 500) {
    throw Object.assign(new Error('Select a bounded set of columns to preview.'), {
      code: 'invalid-argument',
    })
  }
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw Object.assign(new Error('Invalid preview range.'), { code: 'invalid-argument' })
  }
  const sql =
    `SELECT ${columns.map(quoteIdent).join(', ')} FROM main.${quoteIdent(table)} ` +
    `LIMIT ${limit + 1} OFFSET ${offset}`
  const stmt = requireDb().prepare(sql)
  try {
    return readResult(stmt, limit, 32 * 1024 * 1024)
  } finally {
    stmt.free()
  }
}

function runQuery(
  sql: string,
  maxRows: number,
  maxColumns: number,
  maxTextBytes: number,
): SqliteRawResult {
  if (!Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 5001) {
    throw Object.assign(new Error('Invalid result limit.'), { code: 'invalid-argument' })
  }
  if (!Number.isSafeInteger(maxColumns) || maxColumns < 1 || maxColumns > 500) {
    throw Object.assign(new Error('Invalid column limit.'), { code: 'invalid-argument' })
  }
  const stmt = requireDb().prepare(sql)
  try {
    const names = stmt.getColumnNames()
    if (names.length > maxColumns) {
      throw Object.assign(
        new Error(`The result has ${names.length} columns, above the ${maxColumns}-column safety limit.`),
        { code: 'resource-limit' },
      )
    }
    return readResult(stmt, maxRows, maxTextBytes)
  } finally {
    stmt.free()
  }
}

async function handle(request: SqliteWorkerRequest): Promise<unknown> {
  switch (request.type) {
    case 'open': {
      const SQL = await loadSql()
      if (db) {
        db.close()
        db = null
      }
      try {
        db = new SQL.Database(request.bytes)
        db.run('PRAGMA trusted_schema = OFF;')
        db.run('PRAGMA query_only = ON;')
      } catch (error) {
        db = null
        throw new Error(
          `This SQLite database could not be opened: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
      return { version: SQL.Database ? 'sql.js' : 'unknown' }
    }
    case 'list-tables':
      return { tables: listTables() }
    case 'describe':
      return { columns: describeTable(request.table) }
    case 'count':
      return { count: countRows(request.table) }
    case 'select-table':
      selectTable(request.table)
      return {}
    case 'preview':
      return { result: previewTable(request.table, request.columns, request.offset, request.limit) }
    case 'query':
      return {
        result: runQuery(request.sql, request.maxRows, request.maxColumns, request.maxTextBytes),
      }
    case 'close':
      db?.close()
      db = null
      return {}
  }
}

function errorResponse(id: number, error: unknown): SqliteWorkerResponse {
  const candidate = error as { code?: unknown; message?: unknown }
  const code =
    candidate?.code === 'invalid-argument' ||
    candidate?.code === 'resource-limit' ||
    candidate?.code === 'unsupported'
      ? candidate.code
      : 'unknown'
  return {
    id,
    ok: false,
    error: {
      code,
      message:
        error instanceof Error
          ? error.message
          : typeof candidate?.message === 'string'
            ? candidate.message
            : 'The SQLite operation failed.',
    },
  }
}

self.onmessage = (event: MessageEvent<SqliteWorkerRequest>) => {
  const request = event.data
  if (!request || typeof request.id !== 'number') return
  void handle(request).then(
    data => {
      const response: SqliteWorkerResponse = { id: request.id, ok: true, data }
      ;(self as unknown as Worker).postMessage(response)
    },
    error => {
      ;(self as unknown as Worker).postMessage(errorResponse(request.id, error))
    },
  )
}
