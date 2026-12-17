export type SqliteSqlMode = 'wrapped' | 'direct'

export interface AnalyzedSqliteSql {
  sql: string
  keyword: string
  mode: SqliteSqlMode
}

export class SqliteSqlValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SqliteSqlValidationError'
  }
}

const MAX_SQL_LENGTH = 50_000
const WRAPPED_KEYWORDS = new Set(['SELECT', 'WITH', 'VALUES'])
const DIRECT_KEYWORDS = new Set(['PRAGMA', 'EXPLAIN'])

interface ScanResult {
  mask: string
  leadingKeyword: string | null
  unterminated: boolean
}

function scanSqliteSql(sql: string): ScanResult {
  const mask = sql.split('')
  let leadingKeyword: string | null = null
  let index = 0
  let mode: 'normal' | 'single' | 'double' | 'backtick' | 'bracket' | 'line-comment' | 'block-comment' =
    'normal'

  const blank = (position: number) => {
    const character = sql[position] ?? ''
    mask[position] = character === '\n' || character === '\r' ? character : ' '
  }

  while (index < sql.length) {
    const character = sql[index] ?? ''
    const next = sql[index + 1] ?? ''
    if (mode === 'line-comment') {
      if (character === '\n') mode = 'normal'
      else blank(index)
      index += 1
      continue
    }
    if (mode === 'block-comment') {
      if (character === '*' && next === '/') {
        blank(index)
        blank(index + 1)
        mode = 'normal'
        index += 2
      } else {
        blank(index)
        index += 1
      }
      continue
    }
    if (mode === 'single' || mode === 'double' || mode === 'backtick') {
      blank(index)
      const quote = mode === 'single' ? "'" : mode === 'double' ? '"' : '`'
      if (character === quote) {
        if (next === quote) {
          blank(index + 1)
          index += 2
        } else {
          mode = 'normal'
          index += 1
        }
      } else {
        index += 1
      }
      continue
    }
    if (mode === 'bracket') {
      blank(index)
      if (character === ']') mode = 'normal'
      index += 1
      continue
    }

    if (character === '-' && next === '-') {
      blank(index)
      blank(index + 1)
      mode = 'line-comment'
      index += 2
      continue
    }
    if (character === '/' && next === '*') {
      blank(index)
      blank(index + 1)
      mode = 'block-comment'
      index += 2
      continue
    }
    if (character === "'") {
      blank(index)
      mode = 'single'
      index += 1
      continue
    }
    if (character === '"') {
      blank(index)
      mode = 'double'
      index += 1
      continue
    }
    if (character === '`') {
      blank(index)
      mode = 'backtick'
      index += 1
      continue
    }
    if (character === '[') {
      blank(index)
      mode = 'bracket'
      index += 1
      continue
    }
    if (leadingKeyword === null && /[A-Za-z]/.test(character)) {
      const match = /^[A-Za-z]+/.exec(sql.slice(index))
      if (match) {
        leadingKeyword = match[0].toUpperCase()
        index += match[0].length
        continue
      }
    }
    if (leadingKeyword === null && !/\s|;/.test(character)) {
      return { mask: mask.join(''), leadingKeyword: null, unterminated: false }
    }
    index += 1
  }

  return {
    mask: mask.join(''),
    leadingKeyword,
    unterminated:
      mode === 'single' || mode === 'double' || mode === 'backtick' || mode === 'bracket' || mode === 'block-comment',
  }
}

function stripSemiterminators(sql: string, mask: string): string {
  let output = ''
  for (let index = 0; index < sql.length; index += 1) {
    if (mask[index] !== ';') output += sql[index] ?? ''
  }
  return output.trim()
}

/**
 * Restrict SQLite queries to one read-only statement. SELECT/WITH/VALUES are
 * wrapped in a bounded subquery; PRAGMA/EXPLAIN run directly and are row- and
 * byte-bounded by the worker. Database writes are additionally blocked by
 * PRAGMA query_only on the SQLite connection.
 */
export function analyzeSqliteSql(input: string): AnalyzedSqliteSql {
  const sql = input.trim()
  if (sql.length === 0) throw new SqliteSqlValidationError('Enter a SQL query.')
  if (sql.length > MAX_SQL_LENGTH) {
    throw new SqliteSqlValidationError(
      `Queries are limited to ${MAX_SQL_LENGTH.toLocaleString()} characters.`,
    )
  }
  const scan = scanSqliteSql(sql)
  if (scan.unterminated) {
    throw new SqliteSqlValidationError('The query contains an unterminated string, identifier or comment.')
  }
  if (!scan.leadingKeyword) {
    throw new SqliteSqlValidationError('The query does not start with a SQL statement.')
  }
  const statements = scan.mask
    .split(';')
    .map(statement => statement.trim())
    .filter(Boolean)
  if (statements.length > 1) {
    throw new SqliteSqlValidationError('Run one SQL statement at a time.')
  }
  const keyword = scan.leadingKeyword
  const wrapped = WRAPPED_KEYWORDS.has(keyword)
  const direct = DIRECT_KEYWORDS.has(keyword)
  if (!wrapped && !direct) {
    throw new SqliteSqlValidationError(
      'SQLite SQL is read-only. Start with SELECT, WITH, VALUES, EXPLAIN or PRAGMA.',
    )
  }
  const cleaned = stripSemiterminators(sql, scan.mask)
  if (!cleaned) throw new SqliteSqlValidationError('Enter a SQL query.')
  if (keyword === 'PRAGMA' && scan.mask.includes('=')) {
    throw new SqliteSqlValidationError(
      'PRAGMA assignments are disabled. Use a read-only PRAGMA such as PRAGMA table_info(dataset).',
    )
  }
  return {
    sql: cleaned,
    keyword,
    mode: wrapped ? 'wrapped' : 'direct',
  }
}

export function buildBoundedSqliteQuery(analysis: AnalyzedSqliteSql, limit: number): string {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new SqliteSqlValidationError('Invalid result limit.')
  }
  if (analysis.mode === 'wrapped') {
    return `SELECT * FROM (\n${analysis.sql}\n) AS parquetcat_result LIMIT ${limit + 1}`
  }
  return analysis.sql
}
