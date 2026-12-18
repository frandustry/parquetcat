import type { TextEncoding } from './encoding.js'

export type StreamingTextFormat = 'csv' | 'tsv' | 'json' | 'ndjson'

export interface StreamingTextParser {
  readonly format: StreamingTextFormat
  readonly rows: Record<string, unknown>[]
  readonly columnNames: string[]
  readonly limitReached: boolean
  pushBytes(bytes: Uint8Array, eof: boolean): void
  finish(): void
}

function uniqueNames(names: string[], fallbackPrefix: string): string[] {
  const used = new Map<string, number>()
  return names.map((raw, index) => {
    const trimmed = raw.trim()
    const base = trimmed || `${fallbackPrefix}${index + 1}`
    const count = used.get(base) ?? 0
    used.set(base, count + 1)
    return count === 0 ? base : `${base} (${index + 1})`
  })
}

function isScalarLiteral(value: string): boolean {
  return (
    /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) ||
    /^(?:true|false|null|na)$/i.test(value)
  )
}

function looksLikeHeader(record: string[]): boolean {
  let sawValue = false
  for (const cell of record) {
    const trimmed = cell.trim()
    if (!trimmed) continue
    sawValue = true
    if (!isScalarLiteral(trimmed)) return true
  }
  return !sawValue
}

function sniffDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? text
  const counts = new Map<string, number>([
    [',', 0],
    ['\t', 0],
    [';', 0],
    ['|', 0],
  ])
  let inQuotes = false
  for (let index = 0; index < firstLine.length; index += 1) {
    const character = firstLine[index] ?? ''
    if (character === '"') {
      inQuotes = !inQuotes
      continue
    }
    if (!inQuotes && counts.has(character)) {
      counts.set(character, (counts.get(character) ?? 0) + 1)
    }
  }
  let best = ','
  let bestCount = 0
  for (const [candidate, count] of counts) {
    if (count > bestCount) {
      best = candidate
      bestCount = count
    }
  }
  return best
}

class CsvStreamParser implements StreamingTextParser {
  readonly format: StreamingTextFormat
  readonly rows: Record<string, unknown>[] = []
  columnNames: string[] = []
  limitReached = false
  private readonly maxRows: number
  private readonly decoder: TextDecoder
  private delimiter: string | null
  private firstText = true
  private finished = false
  private headerDecided = false
  private field = ''
  private fields: string[] = []
  private inQuotes = false
  private pendingQuote = false
  private atFieldStart = true
  private recordHasContent = false
  private pendingCR = false

  constructor(format: 'csv' | 'tsv', encoding: TextEncoding, maxRows: number) {
    this.format = format
    this.maxRows = maxRows
    this.delimiter = format === 'tsv' ? '\t' : null
    if (encoding === 'utf-16') {
      this.decoder = new TextDecoder('utf-16le', { fatal: true })
    } else if (encoding === 'latin-1') {
      this.decoder = new TextDecoder('latin1')
    } else {
      this.decoder = new TextDecoder('utf-8', { fatal: true })
    }
  }

  pushBytes(bytes: Uint8Array, eof: boolean): void {
    if (this.finished) return
    if (this.limitReached) {
      if (eof) this.finished = true
      return
    }
    let text: string
    try {
      text = this.decoder.decode(bytes, { stream: !eof })
    } catch (error) {
      throw new Error('This CSV/TSV file contains invalid text for its detected encoding.', {
        cause: error,
      })
    }
    if (this.firstText) {
      this.firstText = false
      if (text.startsWith('\uFEFF')) text = text.slice(1)
    }
    if (text) {
      if (this.delimiter === null) this.delimiter = sniffDelimiter(text)
      this.consume(text)
    }
    if (eof) this.finish()
  }

  finish(): void {
    if (this.finished) return
    this.finished = true
    if (this.limitReached) return
    if (this.pendingQuote) {
      this.pendingQuote = false
      this.inQuotes = false
    }
    if (this.inQuotes) {
      throw new Error('The CSV/TSV preview contains an unterminated quoted field.')
    }
    if (this.recordHasContent || this.fields.length > 0 || this.field.length > 0) {
      this.fields.push(this.field)
      this.field = ''
      this.handleRecord(this.fields)
      this.fields = []
    }
  }

  private consume(text: string): void {
    const delimiter = this.delimiter ?? ','
    for (let index = 0; index < text.length; index += 1) {
      if (this.limitReached) return
      const character = text[index] ?? ''
      if (this.pendingCR) {
        this.pendingCR = false
        if (character === '\n') continue
      }
      if (this.inQuotes) {
        if (this.pendingQuote) {
          if (character === '"') {
            this.field += '"'
            this.pendingQuote = false
            continue
          }
          this.pendingQuote = false
          this.inQuotes = false
          // fall through to normal mode for the character after a closing quote
        } else if (character === '"') {
          this.pendingQuote = true
          continue
        } else {
          this.field += character
          continue
        }
      }
      if (this.atFieldStart && character === '"') {
        this.inQuotes = true
        this.atFieldStart = false
        this.recordHasContent = true
        continue
      }
      if (character === delimiter) {
        this.fields.push(this.field)
        this.field = ''
        this.atFieldStart = true
        this.recordHasContent = true
        continue
      }
      if (character === '\r') {
        this.finishRecord()
        this.pendingCR = true
        continue
      }
      if (character === '\n') {
        this.finishRecord()
        continue
      }
      this.field += character
      this.atFieldStart = false
      this.recordHasContent = true
    }
  }

  private finishRecord(): void {
    this.fields.push(this.field)
    this.field = ''
    this.atFieldStart = true
    const record = this.fields
    this.fields = []
    const hasContent = this.recordHasContent
    this.recordHasContent = false
    if (!hasContent && record.length === 1 && (record[0] ?? '') === '') return
    this.handleRecord(record)
  }

  private handleRecord(record: string[]): void {
    if (!this.headerDecided) {
      this.headerDecided = true
      if (looksLikeHeader(record)) {
        this.columnNames = uniqueNames(record, 'column')
        return
      }
      this.columnNames = Array.from({ length: record.length }, (_, index) => `column${index + 1}`)
    }
    if (this.rows.length >= this.maxRows) {
      this.limitReached = true
      return
    }
    const row: Record<string, unknown> = {}
    for (let index = 0; index < this.columnNames.length; index += 1) {
      const name = this.columnNames[index]
      if (!name) continue
      row[name] = index < record.length ? (record[index] ?? '') : ''
    }
    this.rows.push(row)
  }
}

const INCOMPLETE = Symbol('incomplete-json-value')

interface ParsedValue {
  value: unknown
}

class JsonStreamParser implements StreamingTextParser {
  readonly format: StreamingTextFormat
  readonly rows: Record<string, unknown>[] = []
  columnNames: string[] = []
  limitReached = false
  private readonly maxRows: number
  private readonly decoder: TextDecoder
  private firstText = true
  private finished = false
  private buffer = ''
  private mode: 'detect' | 'array' | 'values' | 'done' = 'detect'
  private arrayState: 'valueOrEnd' | 'commaOrEnd' | 'value' = 'valueOrEnd'

  constructor(format: 'json' | 'ndjson', maxRows: number) {
    this.format = format
    this.maxRows = maxRows
    this.decoder = new TextDecoder('utf-8', { fatal: true })
  }

  pushBytes(bytes: Uint8Array, eof: boolean): void {
    if (this.finished) return
    if (this.limitReached) {
      if (eof) this.finished = true
      return
    }
    let text: string
    try {
      text = this.decoder.decode(bytes, { stream: !eof })
    } catch (error) {
      throw new Error('JSON/NDJSON must be valid UTF-8 text.', { cause: error })
    }
    if (this.firstText) {
      this.firstText = false
      if (text.startsWith('\uFEFF')) text = text.slice(1)
    }
    this.buffer += text
    this.process(eof)
    if (eof) this.finish()
  }

  finish(): void {
    if (this.finished) return
    this.finished = true
    if (this.limitReached) return
    this.process(true)
  }

  private skipWhitespace(): void {
    this.buffer = this.buffer.replace(/^\s+/, '')
  }

  private process(eof: boolean): void {
    while (!this.limitReached) {
      this.skipWhitespace()
      if (this.mode === 'detect') {
        if (!this.buffer) {
          if (eof) this.mode = 'done'
          return
        }
        if (this.buffer[0] === '[') {
          this.buffer = this.buffer.slice(1)
          this.mode = 'array'
          this.arrayState = 'valueOrEnd'
          continue
        }
        this.mode = 'values'
        continue
      }
      if (this.mode === 'array') {
        if (this.arrayState === 'valueOrEnd') {
          if (!this.buffer) {
            if (eof) throw new Error('The JSON preview ended before the array was closed.')
            return
          }
          if (this.buffer[0] === ']') {
            this.buffer = this.buffer.slice(1)
            this.mode = 'done'
            continue
          }
          this.arrayState = 'value'
          continue
        }
        if (this.arrayState === 'commaOrEnd') {
          if (!this.buffer) {
            if (eof) throw new Error('The JSON preview ended before the array was closed.')
            return
          }
          const character = this.buffer[0]
          if (character === ',') {
            this.buffer = this.buffer.slice(1)
            this.arrayState = 'value'
            continue
          }
          if (character === ']') {
            this.buffer = this.buffer.slice(1)
            this.mode = 'done'
            continue
          }
          throw new Error('The JSON preview contains invalid array syntax.')
        }
        const parsed = this.parseValue(eof)
        if (parsed === INCOMPLETE) return
        this.emitValue(parsed.value)
        if (this.limitReached) return
        this.arrayState = 'commaOrEnd'
        continue
      }
      if (this.mode === 'values') {
        if (!this.buffer) {
          if (eof) this.mode = 'done'
          return
        }
        const parsed = this.parseValue(eof)
        if (parsed === INCOMPLETE) return
        this.emitValue(parsed.value)
        if (this.limitReached) return
        continue
      }
      if (this.mode === 'done') {
        if (this.buffer) throw new Error('Unexpected trailing content after the JSON preview.')
        return
      }
    }
  }

  private parseValue(eof: boolean): ParsedValue | typeof INCOMPLETE {
    if (!this.buffer) return INCOMPLETE
    const first = this.buffer[0] ?? ''
    if (first === '{' || first === '[') {
      let depth = 0
      let inString = false
      let escaped = false
      for (let index = 0; index < this.buffer.length; index += 1) {
        const character = this.buffer[index] ?? ''
        if (inString) {
          if (escaped) escaped = false
          else if (character === '\\') escaped = true
          else if (character === '"') inString = false
          continue
        }
        if (character === '"') {
          inString = true
          continue
        }
        if (character === '{' || character === '[') depth += 1
        else if (character === '}' || character === ']') {
          depth -= 1
          if (depth === 0) {
            const raw = this.buffer.slice(0, index + 1)
            this.buffer = this.buffer.slice(index + 1)
            try {
              return { value: JSON.parse(raw) as unknown }
            } catch (error) {
              throw new Error('The JSON preview contains an invalid value.', { cause: error })
            }
          }
        }
      }
      if (eof) throw new Error('The JSON preview contains an incomplete value.')
      return INCOMPLETE
    }
    if (first === '"') {
      let escaped = false
      for (let index = 1; index < this.buffer.length; index += 1) {
        const character = this.buffer[index] ?? ''
        if (escaped) {
          escaped = false
          continue
        }
        if (character === '\\') {
          escaped = true
          continue
        }
        if (character === '"') {
          const raw = this.buffer.slice(0, index + 1)
          this.buffer = this.buffer.slice(index + 1)
          try {
            return { value: JSON.parse(raw) as unknown }
          } catch (error) {
            throw new Error('The JSON preview contains an invalid string value.', { cause: error })
          }
        }
      }
      if (eof) throw new Error('The JSON preview contains an unterminated string.')
      return INCOMPLETE
    }
    let index = 0
    while (index < this.buffer.length && !/[\s,\]}]/.test(this.buffer[index] ?? '')) index += 1
    if (index === this.buffer.length && !eof) return INCOMPLETE
    const raw = this.buffer.slice(0, index)
    this.buffer = this.buffer.slice(index)
    if (!raw) throw new Error('The JSON preview contains an invalid value.')
    try {
      return { value: JSON.parse(raw) as unknown }
    } catch (error) {
      throw new Error('The JSON preview contains an invalid value.', { cause: error })
    }
  }

  private emitValue(value: unknown): void {
    if (this.rows.length >= this.maxRows) {
      this.limitReached = true
      return
    }
    let row: Record<string, unknown>
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      row = value as Record<string, unknown>
    } else {
      row = { value }
    }
    for (const key of Object.keys(row)) {
      if (!this.columnNames.includes(key)) this.columnNames.push(key)
    }
    this.rows.push(row)
  }
}

export function createStreamingTextParser(
  format: StreamingTextFormat,
  encoding: TextEncoding,
  maxRows: number,
): StreamingTextParser {
  if (format === 'csv' || format === 'tsv') {
    return new CsvStreamParser(format, encoding, maxRows)
  }
  return new JsonStreamParser(format, maxRows)
}
