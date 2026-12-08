import { TimeUnit, Type, type DataType, type Field } from 'apache-arrow'
import { formatCell } from '../parquet/value.js'
import type { Cell } from '../parquet/types.js'

const MAX_NESTED_ITEMS = 100
const MAX_NESTED_DEPTH = 8

function scaledInteger(value: bigint, scale: number): string {
  const negative = value < 0n
  let digits = (negative ? -value : value).toString()
  if (scale <= 0) return `${negative ? '-' : ''}${digits}`
  if (digits.length <= scale) digits = digits.padStart(scale + 1, '0')
  const split = digits.length - scale
  return `${negative ? '-' : ''}${digits.slice(0, split)}.${digits.slice(split)}`
}

function toBigInt(value: unknown): bigint | null {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number' && Number.isFinite(value)) return BigInt(Math.trunc(value))
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value)
  if (value && typeof value === 'object' && 'toString' in value) {
    const text = String(value)
    if (/^-?\d+$/.test(text)) return BigInt(text)
  }
  return null
}

const MICROS_PER_UNIT: Record<number, number> = {
  [TimeUnit.SECOND]: 1_000_000,
  [TimeUnit.MILLISECOND]: 1_000,
  [TimeUnit.MICROSECOND]: 1,
  [TimeUnit.NANOSECOND]: 0.001,
}

function formatEpochMicros(totalMicros: number, withTimezone: boolean): string | null {
  if (!Number.isFinite(totalMicros) || Math.abs(totalMicros) > Number.MAX_SAFE_INTEGER) return null
  const microsInt = Math.floor(totalMicros)
  const seconds = Math.floor(microsInt / 1_000_000)
  const fraction = microsInt - seconds * 1_000_000
  const date = new Date(seconds * 1000)
  if (Number.isNaN(date.getTime())) return null
  const base = date.toISOString().slice(0, 19)
  const digits = fraction.toString().padStart(6, '0').replace(/0+$/, '')
  return `${base}${digits ? `.${digits}` : ''}${withTimezone ? 'Z' : ''}`
}

/**
 * DuckDB-Wasm 1.32 returns timestamp values as floating-point milliseconds
 * (Date64), even when the Arrow field is annotated as microseconds. Numbers are
 * therefore interpreted as milliseconds. BigInts (other bridges) use the unit.
 */
function formatTimestampValue(value: unknown, type: DataType, withTimezone: boolean): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString()
  }
  if (typeof value === 'number') {
    return formatEpochMicros(value * 1000, withTimezone)
  }
  if (typeof value === 'bigint') {
    const unit = (type as { unit?: TimeUnit }).unit ?? TimeUnit.MILLISECOND
    const factor = MICROS_PER_UNIT[unit] ?? 1
    const micros = Number(value) * factor
    return formatEpochMicros(micros, withTimezone)
  }
  const raw = toBigInt(value)
  if (raw === null) return null
  const unit = (type as { unit?: TimeUnit }).unit ?? TimeUnit.MILLISECOND
  return formatEpochMicros(Number(raw) * (MICROS_PER_UNIT[unit] ?? 1), withTimezone)
}

function formatDateValue(value: unknown, type: DataType): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10)
  }
  const raw = toBigInt(value)
  if (raw === null) return null
  const millis = type.typeId === Type.DateDay ? raw * 86_400_000n : raw
  const date = new Date(Number(millis))
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10)
}

function formatTimeValue(value: unknown, type: DataType): string | null {
  const unit = (type as { unit?: TimeUnit }).unit ?? TimeUnit.MILLISECOND
  const raw = toBigInt(value)
  if (raw === null) return null
  const totalMicros = Number(raw) * (MICROS_PER_UNIT[unit] ?? 1)
  if (!Number.isFinite(totalMicros)) return null
  const microsInt = Math.max(0, Math.floor(totalMicros))
  const seconds = Math.floor(microsInt / 1_000_000)
  const fraction = microsInt - seconds * 1_000_000
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const secs = seconds % 60
  const digits = fraction.toString().padStart(6, '0').replace(/0+$/, '')
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(
    secs,
  ).padStart(2, '0')}${digits ? `.${digits}` : ''}`
}

function isTimestamp(typeId: Type): boolean {
  return (
    typeId === Type.Timestamp ||
    typeId === Type.TimestampSecond ||
    typeId === Type.TimestampMillisecond ||
    typeId === Type.TimestampMicrosecond ||
    typeId === Type.TimestampNanosecond
  )
}

function isTime(typeId: Type): boolean {
  return (
    typeId === Type.Time ||
    typeId === Type.TimeSecond ||
    typeId === Type.TimeMillisecond ||
    typeId === Type.TimeMicrosecond ||
    typeId === Type.TimeNanosecond
  )
}

function decimalText(value: unknown, type: DataType): string | null {
  const scale = (type as { scale?: number }).scale ?? 0
  const raw = toBigInt(value)
  return raw === null ? null : scaledInteger(raw, scale)
}

function fixedBinaryText(value: Uint8Array): string {
  if (value.byteLength !== 16) {
    let preview = ''
    for (let index = 0; index < Math.min(16, value.byteLength); index += 1) {
      preview += (value[index] ?? 0).toString(16).padStart(2, '0')
    }
    return `0x${preview}${value.byteLength > 16 ? '…' : ''} (${value.byteLength} bytes)`
  }
  let signed = 0n
  for (let index = value.byteLength - 1; index >= 0; index -= 1) {
    signed = (signed << 8n) | BigInt(value[index] ?? 0)
  }
  if (signed >= 1n << 127n) signed -= 1n << 128n
  let hex = ''
  for (const byte of value) hex += byte.toString(16).padStart(2, '0')
  return `0x${hex} · 128-bit int ${signed.toString()}`
}

function asListValues(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (value && typeof value === 'object') {
    const candidate = value as {
      toArray?: () => unknown
      get?: (index: number) => unknown
      length?: number
    }
    if (typeof candidate.toArray === 'function') {
      try {
        const result = candidate.toArray()
        if (Array.isArray(result)) return result
      } catch {
        // Fall through to indexed access.
      }
    }
    if (
      typeof candidate.get === 'function' &&
      typeof candidate.length === 'number' &&
      Number.isSafeInteger(candidate.length)
    ) {
      const result: unknown[] = []
      const length = Math.min(candidate.length, MAX_NESTED_ITEMS)
      for (let index = 0; index < length; index += 1) result.push(candidate.get(index))
      return result
    }
  }
  return []
}

/** Convert Arrow nested values (List/Struct/Map) into bounded plain JS data. */
function arrowToPlain(value: unknown, type: DataType, depth = 0): unknown {
  if (value === null || value === undefined) return null
  if (depth > MAX_NESTED_DEPTH) return '[max depth]'
  const typeId = type.typeId
  if (typeId === Type.List) {
    const listType = type as { valueType?: DataType }
    const values = asListValues(value)
    return values
      .slice(0, MAX_NESTED_ITEMS)
      .map(item => arrowToPlain(item, listType.valueType ?? type, depth + 1))
  }
  if (typeId === Type.Struct) {
    const struct = type as { children?: Array<{ name: string; type: DataType }> }
    const children = struct.children ?? []
    const objectValue = value as Record<string, unknown>
    const output: Record<string, unknown> = {}
    for (const child of children.slice(0, MAX_NESTED_ITEMS)) {
      output[child.name] = arrowToPlain(objectValue[child.name], child.type, depth + 1)
    }
    return output
  }
  if (typeId === Type.Map) {
    const mapType = type as { keyType?: DataType; valueType?: DataType }
    if (value instanceof Map) {
      const output: unknown[] = []
      for (const [key, item] of [...value.entries()].slice(0, MAX_NESTED_ITEMS)) {
        output.push([
          arrowToPlain(key, mapType.keyType ?? type, depth + 1),
          arrowToPlain(item, mapType.valueType ?? type, depth + 1),
        ])
      }
      return output
    }
    const entries = asListValues(value).slice(0, MAX_NESTED_ITEMS)
    return entries.map(entry => {
      if (Array.isArray(entry) && entry.length === 2) {
        return [
          arrowToPlain(entry[0], mapType.keyType ?? type, depth + 1),
          arrowToPlain(entry[1], mapType.valueType ?? type, depth + 1),
        ]
      }
      if (entry && typeof entry === 'object' && 'key' in entry && 'value' in entry) {
        const pair = entry as { key: unknown; value: unknown }
        return [
          arrowToPlain(pair.key, mapType.keyType ?? type, depth + 1),
          arrowToPlain(pair.value, mapType.valueType ?? type, depth + 1),
        ]
      }
      return entry
    })
  }
  if (isTimestamp(typeId)) {
    return formatTimestampValue(value, type, Boolean((type as { timezone?: string }).timezone))
  }
  if (typeId === Type.Date || typeId === Type.DateDay || typeId === Type.DateMillisecond) {
    return formatDateValue(value, type)
  }
  if (isTime(typeId)) return formatTimeValue(value, type)
  if (typeId === Type.Decimal) return decimalText(value, type)
  if (typeId === Type.FixedSizeBinary && value instanceof Uint8Array) return fixedBinaryText(value)
  if (typeof value === 'bigint') return value.toString()
  return value
}

export function sqlColumnType(field: Field): string {
  return field.type.toString()
}

export function formatSqlCell(value: unknown, field: Field): Cell {
  if (value === null || value === undefined) return { kind: 'null' }
  const typeId = field.type.typeId
  if (
    typeId === Type.List ||
    typeId === Type.Struct ||
    typeId === Type.Map ||
    typeId === Type.FixedSizeBinary
  ) {
    const plain = arrowToPlain(value, field.type)
    if (typeId === Type.FixedSizeBinary && typeof plain === 'string') {
      return { kind: 'binary', text: plain, copyValue: plain, byteLength: 0, detail: plain }
    }
    return formatCell(plain, undefined)
  }
  if (typeId === Type.Decimal) {
    const text = decimalText(value, field.type)
    if (text !== null) return { kind: 'number', text, copyValue: text }
  }
  if (isTimestamp(typeId)) {
    const text = formatTimestampValue(
      value,
      field.type,
      Boolean((field.type as { timezone?: string | null }).timezone),
    )
    if (text) return { kind: 'timestamp', text, copyValue: text }
  }
  if (typeId === Type.Date || typeId === Type.DateDay || typeId === Type.DateMillisecond) {
    const text = formatDateValue(value, field.type)
    if (text) return { kind: 'timestamp', text, copyValue: text }
  }
  if (isTime(typeId)) {
    const text = formatTimeValue(value, field.type)
    if (text) return { kind: 'string', text, copyValue: text }
  }
  if (typeId === Type.Int64 || typeId === Type.Uint64 || typeof value === 'bigint') {
    const text = typeof value === 'bigint' ? value.toString() : String(value)
    return { kind: 'bigint', text, copyValue: text }
  }
  if (typeId === Type.FixedSizeBinary && value instanceof Uint8Array) {
    const text = fixedBinaryText(value)
    return {
      kind: 'binary',
      text,
      copyValue: text,
      byteLength: value.byteLength,
      detail: text,
    }
  }
  return formatCell(value, undefined)
}
