import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, it } from 'vitest'
import { readDatasetMetadata, type ParsedDataset } from '../../../src/engines/parquet/metadata.js'
import { readPreviewRows } from '../../../src/engines/parquet/preview.js'
import type { ParquetSafetyLimits } from '../../../src/engines/parquet/types.js'
import { LocalFile } from '../../../src/storage/local.js'
import type { RandomAccessFile } from '../../../src/storage/types.js'

const MIB = 1024 * 1024
const KIB = 1024
const FIXTURE_URL = new URL('../../fixtures/sample.parquet', import.meta.url)
const SNAPPY_URL = new URL('../../fixtures/sample-snappy.parquet', import.meta.url)
const LARGE_METADATA_URL = new URL('../../fixtures/large-metadata.parquet', import.meta.url)
const GZIP_URL = new URL('../../fixtures/sample-gzip.parquet', import.meta.url)

const limits: ParquetSafetyLimits = {
  maxMetadataBytes: 64 * MIB,
  initialMetadataFetchBytes: 64 * KIB,
  maxRowGroups: 100_000,
  maxSchemaElements: 100_000,
  maxSchemaDepth: 64,
  maxKeyValueMetadataBytes: 2 * MIB,
  maxRowGroupsSerialized: 1000,
  maxPreviewByteBudget: 64 * MIB,
  maxPreviewRows: 500,
  maxPreviewColumns: 500,
  maxSelectedColumnChunkUncompressedBytes: 1024 * MIB,
  maxPreviewUncompressedBytes: 2048 * MIB,
}

function fileFrom(bytes: Uint8Array, name: string): RandomAccessFile {
  const copy = bytes.slice()
  return new LocalFile(new Blob([copy.buffer as ArrayBuffer]), name)
}

let fixture: Uint8Array
let parsed: ParsedDataset

beforeAll(async () => {
  fixture = new Uint8Array(await readFile(FIXTURE_URL))
  parsed = await readDatasetMetadata(fileFrom(fixture, 'sample.parquet'), limits)
})

describe('readDatasetMetadata', () => {
  it('reads the footer only and summarises the dataset', () => {
    expect(parsed.info.numRows).toBe(12_000n)
    expect(parsed.info.numRowGroups).toBe(6)
    expect(parsed.info.topLevelColumnCount).toBe(14)
    expect(parsed.info.leafColumnCount).toBe(15)
    expect(parsed.info.parquetVersion).toBe(1)
    expect(parsed.info.createdBy).toContain('DuckDB')
    expect(parsed.info.codecs.map(codec => codec.codec)).toEqual(['ZSTD'])
    expect(parsed.info.columns.map(column => column.name)).toContain('tags')
    const tags = parsed.info.columns.find(column => column.name === 'tags')
    expect(tags?.nested).toBe(true)
    expect(parsed.info.rowGroups).toHaveLength(6)
    expect(parsed.info.rowGroups[0]?.numRows).toBe(2048n)
  })

  it('exposes physical and logical schema details with statistics', () => {
    const created = parsed.info.columns.find(column => column.name === 'created_at')
    expect(created?.physicalType).toBe('INT64')
    expect(created?.logicalType).toBe('TIMESTAMP(MICROS, local)')
    expect(created?.statistics?.min).toMatch(/^2024-01-01T/)
    const price = parsed.info.columns.find(column => column.name === 'price')
    expect(price?.precision).toBe(18)
    expect(price?.warning).toMatch(/DECIMAL precision/)
    expect(created?.warning).toMatch(/millisecond precision/)
    const tags = parsed.info.columns.find(column => column.name === 'tags')
    expect(tags?.statistics?.path[0]).toBe('tags')
    const bigUnsigned = parsed.info.columns.find(column => column.name === 'big_unsigned')
    expect(bigUnsigned?.convertedType).toBe('UINT_64')
    const tagsSchema = parsed.info.schema.find(column => column.name === 'tags')
    expect(tagsSchema?.children.length).toBeGreaterThan(0)
    expect(tagsSchema?.convertedType).toBe('LIST')
  })

  it('reads gzip-compressed parquet through hyparquet-compressors', async () => {
    const bytes = new Uint8Array(await readFile(GZIP_URL))
    const gzip = await readDatasetMetadata(fileFrom(bytes, 'sample-gzip.parquet'), limits)
    expect(gzip.info.codecs.map(codec => codec.codec)).toEqual(['GZIP'])
    const preview = await readPreviewRows(
      fileFrom(bytes, 'sample-gzip.parquet'),
      gzip.metadata,
      gzip.schemaTree,
      gzip.info,
      limits,
      { offset: 1995, limit: 5, columns: ['id', 'label'] },
    )
    expect(preview.rows[0]?.label).toMatchObject({ kind: 'string', text: 'gzip-5' })
  })

  it('reads a snappy fixture', async () => {
    const bytes = new Uint8Array(await readFile(SNAPPY_URL))
    const snappy = await readDatasetMetadata(fileFrom(bytes, 'sample-snappy.parquet'), limits)
    expect(snappy.info.numRows).toBe(3000n)
    expect(snappy.info.codecs.map(codec => codec.codec)).toEqual(['SNAPPY'])
  })

  it('incrementally reads a large footer and truncates displayed key-value metadata', async () => {
    const bytes = new Uint8Array(await readFile(LARGE_METADATA_URL))
    const large = await readDatasetMetadata(fileFrom(bytes, 'large-metadata.parquet'), limits)
    expect(large.info.metadataLength).toBeGreaterThan(64 * KIB)
    expect(large.info.keyValueMetadataTruncated).toBe(true)
    const description = large.info.keyValueMetadata.find(entry => entry.key === 'description')
    expect(description?.value.length).toBeLessThanOrEqual(4000)
    expect(description?.value.endsWith('…')).toBe(true)
    const preview = await readPreviewRows(
      fileFrom(bytes, 'large-metadata.parquet'),
      large.metadata,
      large.schemaTree,
      large.info,
      limits,
      { offset: 195, limit: 5, columns: ['id', 'label'] },
    )
    expect(preview.rows).toHaveLength(5)
    expect(preview.rows[0]?.label).toMatchObject({ kind: 'string', text: 'label-195' })
  })

  it('rejects truncated files, bad magic and absurd footer lengths', async () => {
    await expect(
      readDatasetMetadata(
        fileFrom(fixture.slice(0, fixture.length - 10), 'truncated.parquet'),
        limits,
      ),
    ).rejects.toMatchObject({ code: 'invalid-parquet' })

    const bad = fixture.slice()
    bad[0] = 0x00
    await expect(readDatasetMetadata(fileFrom(bad, 'bad-magic.parquet'), limits)).rejects.toMatchObject({
      code: 'invalid-parquet',
    })

    const absurd = fixture.slice()
    new DataView(absurd.buffer, absurd.byteOffset, absurd.byteLength).setUint32(
      absurd.length - 8,
      0xfffffff0,
      true,
    )
    await expect(
      readDatasetMetadata(fileFrom(absurd, 'huge-footer.parquet'), limits),
    ).rejects.toMatchObject({ code: 'resource-limit' })
  })
})

describe('readPreviewRows', () => {
  it('formats nullable, nested, timestamp, binary and special values', async () => {
    const result = await readPreviewRows(
      fileFrom(fixture, 'sample.parquet'),
      parsed.metadata,
      parsed.schemaTree,
      parsed.info,
      limits,
      {
        offset: 0,
        limit: 6,
        columns: [
          'id',
          'id_big',
          'nullable_text',
          'score',
          'created_at',
          'payload',
          'tags',
          'address',
          'big_unsigned',
        ],
      },
    )
    expect(result.rows).toHaveLength(6)
    expect(result.decodedBytes).toBeGreaterThan(0)
    const first = result.rows[0]!
    expect(first.nullable_text).toEqual({ kind: 'null' })
    expect(first.tags).toEqual({ kind: 'null' })
    expect(first.address).toEqual({ kind: 'null' })
    expect(first.big_unsigned).toMatchObject({
      kind: 'bigint',
      text: '18446744073709551615',
    })
    const second = result.rows[1]!
    expect(second.nullable_text).toMatchObject({
      kind: 'string',
      text: 'line one\\nline two',
    })
    expect(second.score).toMatchObject({ kind: 'number', text: 'NaN' })
    expect(second.created_at).toMatchObject({
      kind: 'timestamp',
      text: '2024-01-01T00:00:01.000Z',
    })
    expect(second.payload).toMatchObject({ kind: 'binary' })
    expect(second.tags).toMatchObject({ kind: 'nested' })
    expect(second.address).toMatchObject({ kind: 'nested' })
    expect(JSON.stringify(second.tags)).toContain('tag-1')
  })

  it('preserves INT64 values above 2^53 exactly', async () => {
    const result = await readPreviewRows(
      fileFrom(fixture, 'sample.parquet'),
      parsed.metadata,
      parsed.schemaTree,
      parsed.info,
      limits,
      {
        offset: 5,
        limit: 1,
        columns: ['id_big'],
      },
    )
    expect(result.rows[0]?.id_big).toEqual({
      kind: 'bigint',
      text: '9007199254740993',
      copyValue: '9007199254740993',
    })
  })

  it('reads a middle page without losing rows', async () => {
    const result = await readPreviewRows(
      fileFrom(fixture, 'sample.parquet'),
      parsed.metadata,
      parsed.schemaTree,
      parsed.info,
      limits,
      { offset: 5000, limit: 3, columns: ['id', 'category'] },
    )
    expect(result.offset).toBe(5000)
    expect(
      result.rows.map(row => (row.id?.kind === 'bigint' ? row.id.text : '')),
    ).toEqual(['5000', '5001', '5002'])
    expect(result.columns.map(column => column.name)).toEqual(['id', 'category'])
  })

  it('enforces preview and metadata safety limits', async () => {
    const file = fileFrom(fixture, 'sample.parquet')
    await expect(
      readPreviewRows(
        file,
        parsed.metadata,
        parsed.schemaTree,
        parsed.info,
        { ...limits, maxPreviewRows: 2 },
        { offset: 0, limit: 10, columns: ['id'] },
      ),
    ).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(
      readPreviewRows(
        file,
        parsed.metadata,
        parsed.schemaTree,
        parsed.info,
        { ...limits, maxSelectedColumnChunkUncompressedBytes: 10 },
        { offset: 0, limit: 1, columns: ['id'] },
      ),
    ).rejects.toMatchObject({ code: 'resource-limit' })
    await expect(
      readDatasetMetadata(file, { ...limits, maxMetadataBytes: 100 }),
    ).rejects.toMatchObject({ code: 'resource-limit' })
  })

  it('rejects unknown columns and unsafe page sizes', async () => {
    const file = fileFrom(fixture, 'sample.parquet')
    await expect(
      readPreviewRows(file, parsed.metadata, parsed.schemaTree, parsed.info, limits, {
        offset: 0,
        limit: 10,
        columns: ['not_a_column'],
      }),
    ).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(
      readPreviewRows(file, parsed.metadata, parsed.schemaTree, parsed.info, limits, {
        offset: 0,
        limit: 100_000,
        columns: ['id'],
      }),
    ).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})
