import { describe, expect, it } from 'vitest'
import {
  analyzeSql,
  buildBoundedQuery,
  buildExportQuery,
  SqlValidationError,
} from '../../../src/engines/duckdb/sql.js'

describe('SQL read-only validation', () => {
  it('wraps read-only queries with a bounding limit', () => {
    const analysis = analyzeSql('SELECT * FROM dataset;')
    expect(analysis).toMatchObject({ keyword: 'SELECT', kind: 'select', mode: 'wrapped' })
    expect(analysis.sql).toBe('SELECT * FROM dataset')
    const bounded = buildBoundedQuery(analysis, 1000)
    expect(bounded).toContain('SELECT * FROM (')
    expect(bounded).toContain('LIMIT 1001')
    expect(buildExportQuery(analysis, 1000)).toContain('LIMIT 1000')
  })

  it('allows WITH, FROM, SUMMARIZE and metadata statements', () => {
    for (const sql of [
      'WITH x AS (SELECT 1) SELECT * FROM x',
      'FROM dataset',
      'SUMMARIZE dataset',
    ]) {
      expect(analyzeSql(sql).mode).toBe('wrapped')
    }
    expect(analyzeSql('DESCRIBE dataset').mode).toBe('direct')
    expect(analyzeSql('SHOW ALL').mode).toBe('direct')
    expect(analyzeSql('EXPLAIN SELECT 1').mode).toBe('direct')
  })

  it('ignores semicolons inside strings, identifiers and comments', () => {
    expect(analyzeSql("SELECT ';' AS semi").sql).toBe("SELECT ';' AS semi")
    expect(analyzeSql('SELECT 1 /* ; */').sql).toBe('SELECT 1 /* ; */')
    expect(analyzeSql('SELECT 1 -- ; trailing\n').sql).toContain('trailing')
  })

  it('allows trailing semicolons and comments but rejects second statements', () => {
    expect(analyzeSql('SELECT 1;').sql).toBe('SELECT 1')
    expect(analyzeSql('SELECT 1;;').sql).toBe('SELECT 1')
    expect(analyzeSql('SELECT 1; -- done').sql).toBe('SELECT 1 -- done')
    expect(() => analyzeSql('SELECT 1; DROP TABLE dataset;')).toThrow(SqlValidationError)
    expect(() => analyzeSql('SELECT 1; SELECT 2')).toThrow(/one SQL statement/i)
  })

  it('rejects data-modifying and administrative statements', () => {
    for (const sql of [
      'DROP TABLE dataset',
      'DELETE FROM dataset',
      'INSERT INTO dataset VALUES (1)',
      'CREATE TABLE x AS SELECT 1',
      'COPY dataset TO \'x.parquet\'',
      'ATTACH \'x.db\'',
      'PRAGMA database_list',
      'SET enable_external_access=true',
      'LOAD httpfs',
    ]) {
      expect(() => analyzeSql(sql)).toThrow(SqlValidationError)
    }
  })

  it('rejects EXPLAIN ANALYZE and malformed input', () => {
    expect(() => analyzeSql('EXPLAIN ANALYZE SELECT * FROM dataset')).toThrow(/ANALYZE/i)
    expect(() =>
      analyzeSql("SELECT * FROM read_csv_auto('https://example.com/private.csv')"),
    ).toThrow(/external urls/i)
    expect(() => analyzeSql("SELECT * FROM read_parquet('s3://bucket/file.parquet')")).toThrow(
      /external urls/i,
    )
    expect(() => analyzeSql('')).toThrow(/Enter a SQL query/i)
    expect(() => analyzeSql('SELECT \'unterminated')).toThrow(/unterminated/i)
    expect(() => analyzeSql('/* unterminated')).toThrow(/unterminated/i)
    expect(() => analyzeSql('   ')).toThrow()
    expect(() => buildBoundedQuery(analyzeSql('SELECT 1'), 0)).toThrow(/limit/i)
    expect(() => buildExportQuery(analyzeSql('DESCRIBE dataset'), 10)).toThrow(/export/i)
  })
})
