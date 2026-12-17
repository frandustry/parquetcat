import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { readXlsxSheetNames } from '../../../src/engines/tabular/xlsx.js'
import { StorageError } from '../../../src/storage/types.js'

describe('readXlsxSheetNames', () => {
  it('reads worksheet names in workbook order and decodes XML entities', async () => {
    const bytes = await readFile(new URL('../../fixtures/sample.xlsx', import.meta.url))
    expect(readXlsxSheetNames(new Uint8Array(bytes))).toEqual(['Orders', 'Summary & Totals'])
  })

  it('returns a controlled error for non-XLSX bytes', () => {
    expect(() => readXlsxSheetNames(new TextEncoder().encode('not a zip'))).toThrow(StorageError)
  })
})
