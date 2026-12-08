export type SqlMode = 'wrapped' | 'direct'
export type SqlKind = 'select' | 'describe' | 'show' | 'explain' | 'summarize'

export interface AnalyzedSql {
  sql: string
  keyword: string
  kind: SqlKind
  mode: SqlMode
}

export class SqlValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SqlValidationError'
  }
}

const MAX_SQL_LENGTH = 50_000
const WRAPPED_KEYWORDS: Record<string, SqlKind> = {
  SELECT: 'select',
  WITH: 'select',
  FROM: 'select',
  SUMMARIZE: 'summarize',
}
const DIRECT_KEYWORDS: Record<string, SqlKind> = {
  DESCRIBE: 'describe',
  SHOW: 'show',
  EXPLAIN: 'explain',
}

interface ScanResult {
  mask: string
  leadingKeyword: string | null
  unterminated: boolean
}

/**
 * Build a same-length mask where strings and comments are replaced by spaces.
 * Semicolons and keywords outside strings/comments remain visible. This lets
 * statement splitting ignore quoted semicolons without a full SQL parser.
 */
function scanSql(sql: string): ScanResult {
  const mask = sql.split('')
  let leadingKeyword: string | null = null
  let index = 0
  let mode: 'normal' | 'single' | 'double' | 'backtick' | 'line-comment' | 'block-comment' | 'dollar' =
    'normal'
  let dollarTag = ''

  const blank = (position: number) => {
    const character = sql[position] ?? ''
    mask[position] = character === '\n' || character === '\r' ? character : ' '
  }

  while (index < sql.length) {
    const character = sql[index] ?? ''
    const next = sql[index + 1] ?? ''
    if (mode === 'line-comment') {
      if (character === '\n') {
        mode = 'normal'
      } else {
        blank(index)
      }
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
    if (mode === 'single') {
      blank(index)
      if (character === "'") {
        if (next === "'") {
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
    if (mode === 'double') {
      blank(index)
      if (character === '"') {
        if (next === '"') {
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
    if (mode === 'backtick') {
      blank(index)
      if (character === '`') mode = 'normal'
      index += 1
      continue
    }
    if (mode === 'dollar') {
      if (sql.startsWith(dollarTag, index)) {
        for (let offset = 0; offset < dollarTag.length; offset += 1) blank(index + offset)
        index += dollarTag.length
        mode = 'normal'
      } else {
        blank(index)
        index += 1
      }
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
    if (character === '$') {
      const match = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(sql.slice(index))
      if (match) {
        dollarTag = match[0]
        for (let offset = 0; offset < dollarTag.length; offset += 1) blank(index + offset)
        mode = 'dollar'
        index += dollarTag.length
        continue
      }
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
      mode === 'single' || mode === 'double' || mode === 'block-comment' || mode === 'dollar',
  }
}

function stripStatementTerminators(sql: string, mask: string): string {
  let output = ''
  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index] ?? ''
    if (mask[index] !== ';') output += character
  }
  return output.trim()
}

/**
 * Restrict SQL to read-only statements. SELECT/WITH/FROM/SUMMARIZE are wrapped
 * in a subquery with a bounding LIMIT, which also makes DDL/DML unparseable.
 * DESCRIBE/SHOW/EXPLAIN are metadata-only and bounded after execution.
 */
export function analyzeSql(input: string): AnalyzedSql {
  const sql = input.trim()
  if (sql.length === 0) throw new SqlValidationError('Enter a SQL query.')
  if (sql.length > MAX_SQL_LENGTH) {
    throw new SqlValidationError(
      `Queries are limited to ${MAX_SQL_LENGTH.toLocaleString()} characters.`,
    )
  }
  const scan = scanSql(sql)
  if (scan.unterminated) {
    throw new SqlValidationError('The query contains an unterminated string or comment.')
  }
  if (/\b(?:https?|s3|gs|azure|abfs|hdfs|file):\/\//i.test(sql)) {
    throw new SqlValidationError(
      'External URLs are not allowed in ParquetCat SQL. Query the loaded dataset only.',
    )
  }
  if (!scan.leadingKeyword) {
    throw new SqlValidationError('The query does not start with a SQL statement.')
  }
  const statements = scan.mask
    .split(';')
    .map(statement => statement.trim())
    .filter(Boolean)
  if (statements.length > 1) {
    throw new SqlValidationError('Run one SQL statement at a time.')
  }
  if (statements.length === 0) {
    throw new SqlValidationError('Enter a SQL query.')
  }

  const keyword = scan.leadingKeyword
  const wrappedKind = WRAPPED_KEYWORDS[keyword]
  const directKind = DIRECT_KEYWORDS[keyword]
  const kind = wrappedKind ?? directKind
  if (!kind) {
    throw new SqlValidationError(
      'ParquetCat SQL is read-only. Start with SELECT, WITH, FROM, SUMMARIZE, DESCRIBE, SHOW or EXPLAIN.',
    )
  }
  if (kind === 'explain' && /\bANALYZE\b/i.test(scan.mask)) {
    throw new SqlValidationError(
      'EXPLAIN ANALYZE is disabled because it executes the statement. Use EXPLAIN, or run a read-only SELECT.',
    )
  }

  const cleaned = stripStatementTerminators(sql, scan.mask)
  if (!cleaned) throw new SqlValidationError('Enter a SQL query.')
  return {
    sql: cleaned,
    keyword,
    kind,
    mode: wrappedKind ? 'wrapped' : 'direct',
  }
}

export function buildBoundedQuery(analysis: AnalyzedSql, limit: number): string {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new SqlValidationError('Invalid result limit.')
  }
  if (analysis.mode === 'wrapped') {
    return `SELECT * FROM (\n${analysis.sql}\n) AS parquetcat_result LIMIT ${limit + 1}`
  }
  return analysis.sql
}

export function buildExportQuery(analysis: AnalyzedSql, limit: number): string {
  if (analysis.mode !== 'wrapped') {
    throw new SqlValidationError('Only query results can be exported.')
  }
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new SqlValidationError('Invalid result limit.')
  }
  return `SELECT * FROM (\n${analysis.sql}\n) AS parquetcat_export LIMIT ${limit}`
}
