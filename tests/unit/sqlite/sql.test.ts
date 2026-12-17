import { describe, expect, it } from 'vitest'
import {
  analyzeSqliteSql,
  buildBoundedSqliteQuery,
  SqliteSqlValidationError,
} from '../../../src/engines/sqlite/sql.js'

describe('SQLite SQL validation', () => {
  it('wraps SELECT, WITH and VALUES with a bounded limit', () => {
    expect(analyzeSqliteSql('SELECT * FROM dataset;')).toMatchObject({
      keyword: 'SELECT',
      mode: 'wrapped',
      sql: 'SELECT * FROM dataset',
    })
    expect(analyzeSqliteSql('WITH x AS (SELECT 1) SELECT * FROM x').mode).toBe('wrapped')
    expect(analyzeSqliteSql('VALUES (1), (2)').mode).toBe('wrapped')
    const bounded = buildBoundedSqliteQuery(analyzeSqliteSql('SELECT 1;'), 100)
    expect(bounded).toContain('parquetcat_result')
    expect(bounded).toContain('LIMIT 101')
  })

  it('allows read-only PRAGMA and EXPLAIN directly', () => {
    expect(analyzeSqliteSql('PRAGMA table_info(dataset)')).toMatchObject({
      keyword: 'PRAGMA',
      mode: 'direct',
    })
    expect(analyzeSqliteSql('EXPLAIN QUERY PLAN SELECT * FROM dataset')).toMatchObject({
      keyword: 'EXPLAIN',
      mode: 'direct',
    })
    expect(buildBoundedSqliteQuery(analyzeSqliteSql('EXPLAIN SELECT 1'), 50)).toBe(
      'EXPLAIN SELECT 1',
    )
  })

  it('rejects writes, multiple statements and PRAGMA assignments', () => {
    for (const sql of [
      'DELETE FROM dataset',
      'INSERT INTO dataset VALUES (1)',
      'UPDATE dataset SET a = 1',
      'CREATE TABLE x(a)',
      'ATTACH DATABASE \'x\' AS y',
      'PRAGMA query_only = OFF',
      'PRAGMA writable_schema=ON',
      'SELECT 1; SELECT 2',
      "SELECT 'unterminated",
      '',
    ]) {
      expect(() => analyzeSqliteSql(sql), sql).toThrow(SqliteSqlValidationError)
    }
  })

  it('ignores semicolons and comments inside quoted text', () => {
    expect(analyzeSqliteSql("SELECT ';' AS x -- comment; still comment").sql).toContain("';'")
    expect(() => analyzeSqliteSql('/* ; */ SELECT 1; -- tail')).not.toThrow()
    expect(analyzeSqliteSql('SELECT [a;b] FROM dataset').sql).toContain('[a;b]')
  })
})
