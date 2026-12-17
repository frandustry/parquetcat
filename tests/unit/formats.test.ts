import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import {
  SUPPORTED_ACCEPT,
  SUPPORTED_FORMATS_LABEL,
  detectDbContainerFormat,
  detectFormatFromDriveMetadata,
  detectFormatFromName,
  detectLocalFormat,
  formatLabel,
  stripFileExtension,
} from '../../src/formats.js'
import { StorageError } from '../../src/storage/types.js'

const fixture = async (name: string): Promise<File> => {
  const bytes = await readFile(new URL(`../../tests/fixtures/${name}`, import.meta.url))
  return new File([bytes], name)
}

describe('format detection', () => {
  it('maps supported extensions case-insensitively', () => {
    expect(detectFormatFromName('data.PARQUET')).toBe('parquet')
    expect(detectFormatFromName('data.csv')).toBe('csv')
    expect(detectFormatFromName('data.tsv')).toBe('tsv')
    expect(detectFormatFromName('data.tab')).toBe('tsv')
    expect(detectFormatFromName('data.json')).toBe('json')
    expect(detectFormatFromName('data.ndjson')).toBe('ndjson')
    expect(detectFormatFromName('data.jsonl')).toBe('ndjson')
    expect(detectFormatFromName('sheet.xlsx')).toBe('xlsx')
    expect(detectFormatFromName('db.sqlite')).toBe('sqlite')
    expect(detectFormatFromName('db.sqlite3')).toBe('sqlite')
    expect(detectFormatFromName('db.db')).toBe('sqlite')
    expect(detectFormatFromName('db.duckdb')).toBe('duckdb')
    expect(detectFormatFromName('db.ddb')).toBe('duckdb')
    expect(detectFormatFromName('legacy.xls')).toBeNull()
    expect(detectFormatFromName('legacy.xlsb')).toBeNull()
    expect(detectFormatFromName('photo.png')).toBeNull()
  })

  it('detects Drive formats from name or MIME fallback', () => {
    expect(detectFormatFromDriveMetadata('data.csv', 'text/plain')).toBe('csv')
    expect(detectFormatFromDriveMetadata('data.bin', 'application/vnd.apache.parquet')).toBe('parquet')
    expect(detectFormatFromDriveMetadata('data.bin', 'text/csv')).toBe('csv')
    expect(detectFormatFromDriveMetadata('data.bin', 'application/json')).toBe('json')
    expect(detectFormatFromDriveMetadata('data.bin', 'application/x-ndjson')).toBe('ndjson')
    expect(detectFormatFromDriveMetadata('data.xlsx', 'application/octet-stream')).toBe('xlsx')
    expect(detectFormatFromDriveMetadata('data.sqlite', 'application/octet-stream')).toBe('sqlite')
    expect(detectFormatFromDriveMetadata('data.duckdb', 'application/octet-stream')).toBe('duckdb')
    expect(detectFormatFromDriveMetadata('photo.png', 'image/png')).toBeNull()
  })

  it('accepts every supported fixture and rejects legacy/unsupported files', async () => {
    for (const [name, format] of [
      ['sample.parquet', 'parquet'],
      ['sample.csv', 'csv'],
      ['sample.tsv', 'tsv'],
      ['sample.json', 'json'],
      ['sample.ndjson', 'ndjson'],
      ['sample.xlsx', 'xlsx'],
      ['sample.sqlite', 'sqlite'],
      ['sample.duckdb', 'duckdb'],
    ] as const) {
      expect(await detectLocalFormat(await fixture(name))).toBe(format)
    }
    const legacy = new File(['hello'], 'old.xls')
    await expect(detectLocalFormat(legacy)).rejects.toMatchObject({ code: 'unsupported' })
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8])], 'photo.png')
    await expect(detectLocalFormat(png)).rejects.toMatchObject({ code: 'unsupported' })
  })

  it('sniffs a .db container from magic bytes and rejects unknown .db contents', async () => {
    const sqlite = await fixture('sample.sqlite')
    const duckdb = await fixture('sample.duckdb')
    expect(await detectDbContainerFormat(sqlite)).toBe('sqlite')
    expect(await detectDbContainerFormat(duckdb)).toBe('duckdb')
    await expect(
      detectDbContainerFormat(new File([new Uint8Array(32)], 'unknown.db')),
    ).rejects.toBeInstanceOf(StorageError)

    expect(await detectLocalFormat(new File([await sqlite.arrayBuffer()], 'renamed.db'))).toBe('sqlite')
    expect(await detectLocalFormat(new File([await duckdb.arrayBuffer()], 'renamed.db'))).toBe('duckdb')
  })

  it('detects known magic bytes without an extension', async () => {
    const sqliteBytes = await readFile(new URL('../../tests/fixtures/sample.sqlite', import.meta.url))
    const duckBytes = await readFile(new URL('../../tests/fixtures/sample.duckdb', import.meta.url))
    const parquetBytes = await readFile(new URL('../../tests/fixtures/sample.parquet', import.meta.url))
    expect(await detectLocalFormat(new File([sqliteBytes], 'mystery.bin'))).toBe('sqlite')
    expect(await detectLocalFormat(new File([duckBytes], 'mystery.bin'))).toBe('duckdb')
    expect(await detectLocalFormat(new File([parquetBytes], 'mystery.bin'))).toBe('parquet')
  })

  it('exposes labels, extension stripping and an accept list', () => {
    expect(formatLabel('sqlite')).toBe('SQLite database')
    expect(formatLabel('xlsx')).toBe('Excel workbook')
    expect(stripFileExtension('a/b/sales.2026.csv')).toBe('sales.2026')
    expect(stripFileExtension('noext')).toBe('noext')
    for (const extension of ['parquet', 'csv', 'tsv', 'json', 'ndjson', 'xlsx', 'sqlite', 'duckdb']) {
      expect(SUPPORTED_ACCEPT).toContain(`.${extension}`)
    }
    expect(SUPPORTED_FORMATS_LABEL).toContain('SQLite')
    expect(SUPPORTED_FORMATS_LABEL).toContain('DuckDB')
  })
})
