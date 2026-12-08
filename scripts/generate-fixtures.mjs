#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parquetWriteBuffer } from 'hyparquet-writer'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const fixtures = join(root, 'tests/fixtures')
const samplePath = join(fixtures, 'sample.parquet')

try {
  execFileSync('duckdb', ['-c', `.read ${join(fixtures, 'generate-sample.sql')}`], {
    cwd: root,
    stdio: 'inherit',
  })
} catch (error) {
  console.error(
    'DuckDB CLI is required to regenerate fixtures. Install it from https://duckdb.org/ and retry.',
  )
  throw error
}

const sample = await readFile(samplePath)
await writeFile(join(fixtures, 'truncated.parquet'), sample.subarray(0, 100))
const badMagic = Buffer.from(sample)
badMagic.write('NOPE', 0, 'ascii')
await writeFile(join(fixtures, 'bad-magic.parquet'), badMagic)

// A footer larger than ParquetCat's initial 64 KiB fetch, used to verify that
// metadata is fetched incrementally and that oversized key-value metadata is
// displayed with explicit truncation.
const wideMetadata = parquetWriteBuffer({
  columnData: [
    {
      name: 'id',
      data: Array.from({ length: 200 }, (_, index) => BigInt(index)),
      type: 'INT64',
    },
    {
      name: 'label',
      data: Array.from({ length: 200 }, (_, index) => `label-${index}`),
      type: 'STRING',
    },
  ],
  kvMetadata: [{ key: 'description', value: 'metadata-'.repeat(120_000) }],
  rowGroupSize: 50,
})
await writeFile(join(fixtures, 'large-metadata.parquet'), Buffer.from(wideMetadata))
console.log('Fixtures generated in tests/fixtures.')
