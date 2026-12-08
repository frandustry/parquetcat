import type { Cell, PreviewColumnType } from './types.js'

const MAX_DISPLAY_CHARS = 240
const MAX_COPY_CHARS = 10_000
const MAX_DETAIL_CHARS = 8_000
const MAX_BINARY_PREVIEW_BYTES = 64
const MAX_BINARY_COPY_BYTES = 2_048
const MAX_NESTED_ITEMS = 100
const MAX_NESTED_DEPTH = 12

function singleLine(value: string, maxLength: number): string {
  let result = ''
  let truncated = false
  for (const character of value) {
    if (result.length >= maxLength - 1) {
      truncated = true
      break
    }
    const code = character.codePointAt(0) ?? 0
    if (code < 32 || code === 127) {
      switch (character) {
        case '\n':
          result += '\\n'
          break
        case '\r':
          result += '\\r'
          break
        case '\t':
          result += '\\t'
          break
        default:
          result += `\\u${code.toString(16).padStart(4, '0')}`
      }
    } else {
      result += character
    }
  }
  return truncated ? `${result.slice(0, Math.max(0, maxLength - 1))}…` : result
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength)}\n… truncated` : value
}

function hex(bytes: Uint8Array, maxBytes: number): { hex: string; truncated: boolean } {
  const length = Math.min(bytes.length, maxBytes)
  let output = ''
  for (let index = 0; index < length; index += 1) {
    output += bytes[index]?.toString(16).padStart(2, '0') ?? '00'
  }
  return { hex: output, truncated: bytes.length > maxBytes }
}

function boundedValue(value: unknown, depth: number): unknown {
  if (depth > MAX_NESTED_DEPTH) return '[max depth]'
  if (value === null || value === undefined) return null
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'NaN'
    if (value === Infinity) return 'Infinity'
    if (value === -Infinity) return '-Infinity'
    return value
  }
  if (typeof value === 'string') return truncate(value, 2_000)
  if (typeof value === 'boolean') return value
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Uint8Array) {
    const encoded = hex(value, 64)
    return {
      $binary: encoded.hex,
      byteLength: value.length,
      ...(encoded.truncated ? { truncated: true } : {}),
    }
  }
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_NESTED_ITEMS).map(item => boundedValue(item, depth + 1))
    if (value.length > MAX_NESTED_ITEMS) items.push(`… ${value.length - MAX_NESTED_ITEMS} more items`)
    return items
  }
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {}
    let count = 0
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (count >= MAX_NESTED_ITEMS) {
        result['…'] = 'more fields omitted'
        break
      }
      result[key] = boundedValue(item, depth + 1)
      count += 1
    }
    return result
  }
  return String(value)
}

function nestedJson(value: unknown): { compact: string; pretty: string } {
  let pretty: string
  try {
    pretty = JSON.stringify(boundedValue(value, 0), null, 2)
  } catch {
    pretty = String(value)
  }
  const boundedPretty = truncate(pretty, MAX_DETAIL_CHARS)
  return {
    pretty: boundedPretty,
    compact: singleLine(boundedPretty.replace(/\s+/g, ' '), MAX_DISPLAY_CHARS),
  }
}

function cellForString(value: string): Cell {
  const text = singleLine(value, MAX_DISPLAY_CHARS)
  const copyValue = value.length > MAX_COPY_CHARS ? `${value.slice(0, MAX_COPY_CHARS)}\n… truncated` : value
  return { kind: 'string', text, copyValue }
}

export function formatCell(value: unknown, column: PreviewColumnType | undefined): Cell {
  if (value === null || value === undefined) return { kind: 'null' }
  if (typeof value === 'bigint') {
    const exact = value.toString()
    return { kind: 'bigint', text: exact, copyValue: exact }
  }
  if (typeof value === 'number') {
    const text =
      Number.isNaN(value)
        ? 'NaN'
        : value === Infinity
          ? 'Infinity'
          : value === -Infinity
            ? '-Infinity'
            : String(value)
    return { kind: 'number', text, copyValue: text }
  }
  if (typeof value === 'boolean') {
    return { kind: 'boolean', text: value ? 'true' : 'false', copyValue: value ? 'true' : 'false' }
  }
  if (typeof value === 'string') return cellForString(value)
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      return { kind: 'timestamp', text: 'Invalid date', copyValue: 'Invalid date' }
    }
    const iso = value.toISOString()
    const text = column?.isDate ? iso.slice(0, 10) : iso
    return { kind: 'timestamp', text, copyValue: text }
  }
  if (value instanceof Uint8Array) {
    const preview = hex(value, MAX_BINARY_PREVIEW_BYTES)
    const copy = hex(value, MAX_BINARY_COPY_BYTES)
    const text = `0x${preview.hex}${preview.truncated ? '…' : ''} · ${value.length} bytes`
    const copyValue = `0x${copy.hex}${copy.truncated ? '…' : ''}`
    const detail = truncate(
      `0x${hex(value, 512).hex}${value.length > 512 ? '…' : ''}\n${value.length} bytes`,
      MAX_DETAIL_CHARS,
    )
    return { kind: 'binary', text, copyValue, byteLength: value.length, detail }
  }
  if (typeof value === 'object') {
    const json = nestedJson(value)
    return {
      kind: 'nested',
      text: json.compact,
      copyValue: truncate(json.pretty, MAX_COPY_CHARS),
      detail: json.pretty,
    }
  }
  return cellForString(String(value))
}
