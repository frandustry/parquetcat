import { describe, expect, it } from 'vitest'
import {
  detectCsvEncodingFromSample,
  validateJsonEncodingSample,
} from '../../../src/engines/tabular/encoding.js'
import { StorageError } from '../../../src/storage/types.js'

const bytes = (...values: number[]): Uint8Array => new Uint8Array(values)

describe('CSV/TSV encoding detection', () => {
  it('accepts UTF-8 with or without BOM', () => {
    expect(detectCsvEncodingFromSample(new TextEncoder().encode('id,name\n1,José\n'))).toEqual({
      encoding: 'utf-8',
      warning: null,
    })
    expect(
      detectCsvEncodingFromSample(
        new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('id,name\n')]),
      ),
    ).toEqual({ encoding: 'utf-8', warning: null })
  })

  it('detects UTF-16LE BOM and falls back to Latin-1 for invalid UTF-8 text', () => {
    const utf16 = new Uint8Array([0xff, 0xfe, 0x69, 0x00, 0x64, 0x00])
    expect(detectCsvEncodingFromSample(utf16).encoding).toBe('utf-16')
    expect(detectCsvEncodingFromSample(utf16).warning).toMatch(/UTF-16LE/i)
    const latin1 = new Uint8Array([0x69, 0x64, 0x0a, 0x4a, 0x6f, 0x73, 0xe9])
    expect(detectCsvEncodingFromSample(latin1)).toMatchObject({
      encoding: 'latin-1',
    })
  })

  it('rejects UTF-16BE, UTF-32 and binary/NUL content with controlled errors', () => {
    expect(() => detectCsvEncodingFromSample(bytes(0xfe, 0xff, 0x00, 0x69))).toThrow(StorageError)
    expect(() => detectCsvEncodingFromSample(bytes(0xff, 0xfe, 0x00, 0x00))).toThrow(/UTF-32/i)
    expect(() => detectCsvEncodingFromSample(bytes(0xff, 0xfe, 0x00, 0x00, 0x69))).toThrow(/UTF-32/i)
    expect(() => detectCsvEncodingFromSample(bytes(0x00, 0x00, 0xfe, 0xff, 0x00))).toThrow(
      /UTF-32/i,
    )
    expect(() => detectCsvEncodingFromSample(bytes(0x69, 0x00, 0xff, 0x80))).toThrow(
      /not valid UTF-8/i,
    )
  })

  it('validates JSON as UTF-8 and rejects UTF-16/32', () => {
    expect(() => validateJsonEncodingSample(new TextEncoder().encode('{"a":1}'))).not.toThrow()
    expect(() => validateJsonEncodingSample(bytes(0xef, 0xbb, 0xbf, 0x7b, 0x7d))).not.toThrow()
    expect(() => validateJsonEncodingSample(bytes(0xff, 0xfe, 0x7b, 0x00))).toThrow(
      /must be UTF-8/i,
    )
    expect(() => validateJsonEncodingSample(bytes(0x7b, 0xff))).toThrow(/must be UTF-8/i)
  })
})
