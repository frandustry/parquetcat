import { describe, expect, it } from 'vitest'
import { createStreamingTextParser } from '../../../src/engines/tabular/streamingText.js'

function feed(parser: ReturnType<typeof createStreamingTextParser>, text: string, chunkSize: number): void {
  const bytes = new TextEncoder().encode(text)
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const end = Math.min(bytes.length, offset + chunkSize)
    parser.pushBytes(bytes.subarray(offset, end), end >= bytes.length)
  }
  parser.finish()
}

describe('streaming text preview parsers', () => {
  it('parses CSV incrementally across quotes, escaped quotes, CRLF and chunk boundaries', () => {
    const csv = 'id,name,note\r\n1,Alice,"hello, ""world"""\r\n2,Bob,"line1\nline2"\r\n3,Carol,\r\n'
    const parser = createStreamingTextParser('csv', 'utf-8', 100)
    feed(parser, csv, 3)
    expect(parser.columnNames).toEqual(['id', 'name', 'note'])
    expect(parser.rows).toEqual([
      { id: '1', name: 'Alice', note: 'hello, "world"' },
      { id: '2', name: 'Bob', note: 'line1\nline2' },
      { id: '3', name: 'Carol', note: '' },
    ])
  })

  it('parses TSV and supports headerless numeric CSV data', () => {
    const tsv = createStreamingTextParser('tsv', 'utf-8', 100)
    feed(tsv, 'id\tname\n1\tAlice\n', 4)
    expect(tsv.columnNames).toEqual(['id', 'name'])
    expect(tsv.rows).toEqual([{ id: '1', name: 'Alice' }])

    const headerless = createStreamingTextParser('csv', 'utf-8', 100)
    feed(headerless, '1,2\n3,4\n', 2)
    expect(headerless.columnNames).toEqual(['column1', 'column2'])
    expect(headerless.rows).toEqual([
      { column1: '1', column2: '2' },
      { column1: '3', column2: '4' },
    ])
  })

  it('parses a JSON array incrementally with nested values and split chunks', () => {
    const json = '[{"id":1,"name":"Alice","tags":["a","b"]},{"id":2,"name":"Bob","note":"x\\"y"}]'
    const parser = createStreamingTextParser('json', 'utf-8', 100)
    feed(parser, json, 5)
    expect(parser.columnNames).toEqual(['id', 'name', 'tags', 'note'])
    expect(parser.rows).toEqual([
      { id: 1, name: 'Alice', tags: ['a', 'b'] },
      { id: 2, name: 'Bob', note: 'x"y' },
    ])
  })

  it('parses NDJSON and concatenated JSON objects incrementally', () => {
    const ndjson = '{"id":1,"name":"Alice"}\n{"id":2,"name":"Bob"}\n'
    const parser = createStreamingTextParser('ndjson', 'utf-8', 100)
    feed(parser, ndjson, 4)
    expect(parser.columnNames).toEqual(['id', 'name'])
    expect(parser.rows).toEqual([
      { id: 1, name: 'Alice' },
      { id: 2, name: 'Bob' },
    ])

    const single = createStreamingTextParser('json', 'utf-8', 100)
    feed(single, '{"id":1}', 2)
    expect(single.rows).toEqual([{ id: 1 }])
  })

  it('caps preview rows and reports limitReached', () => {
    const parser = createStreamingTextParser('csv', 'utf-8', 2)
    feed(parser, 'id\n1\n2\n3\n', 2)
    expect(parser.rows).toEqual([{ id: '1' }, { id: '2' }])
    expect(parser.limitReached).toBe(true)
  })

  it('rejects malformed JSON and unterminated CSV quotes', () => {
    const badJson = createStreamingTextParser('json', 'utf-8', 100)
    expect(() => feed(badJson, '[{"id":1}', 3)).toThrow(/JSON|incomplete|array/i)

    const badCsv = createStreamingTextParser('csv', 'utf-8', 100)
    expect(() => feed(badCsv, 'id,name\n1,"unterminated\n', 4)).toThrow(/unterminated/i)
  })
})
