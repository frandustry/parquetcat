import { StorageError } from './storage/types.js'

export type { DatasetFormat, TabularFormat } from './engines/tabular/types.js'
import type { DatasetFormat, TabularFormat } from './engines/tabular/types.js'

export interface FormatDefinition {
  format: DatasetFormat
  label: string
  extensions: string[]
  acceptTypes: string[]
  description: string
}

export const FORMAT_DEFINITIONS: readonly FormatDefinition[] = [
  {
    format: 'parquet',
    label: 'Parquet',
    extensions: ['parquet'],
    acceptTypes: ['application/vnd.apache.parquet', 'application/x-parquet'],
    description: 'Footer metadata and byte-range previews.',
  },
  {
    format: 'csv',
    label: 'CSV',
    extensions: ['csv'],
    acceptTypes: ['text/csv'],
    description: 'Delimited text with inferred column types.',
  },
  {
    format: 'tsv',
    label: 'TSV',
    extensions: ['tsv', 'tab'],
    acceptTypes: ['text/tab-separated-values'],
    description: 'Tab-separated text with inferred column types.',
  },
  {
    format: 'json',
    label: 'JSON',
    extensions: ['json'],
    acceptTypes: ['application/json'],
    description: 'JSON arrays or objects with inferred columns.',
  },
  {
    format: 'ndjson',
    label: 'NDJSON',
    extensions: ['ndjson', 'jsonl'],
    acceptTypes: ['application/x-ndjson', 'application/ndjson'],
    description: 'Newline-delimited JSON records.',
  },
  {
    format: 'xlsx',
    label: 'Excel workbook',
    extensions: ['xlsx'],
    acceptTypes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    description: 'Excel .xlsx worksheets (legacy .xls is not supported).',
  },
  {
    format: 'sqlite',
    label: 'SQLite database',
    extensions: ['sqlite', 'sqlite3', 'db'],
    acceptTypes: ['application/vnd.sqlite3', 'application/x-sqlite3'],
    description: 'SQLite tables and views in read-only mode.',
  },
  {
    format: 'duckdb',
    label: 'DuckDB database',
    extensions: ['duckdb', 'ddb'],
    acceptTypes: ['application/vnd.duckdb'],
    description: 'DuckDB database files attached read-only.',
  },
] as const

const FORMAT_BY_ID = new Map(FORMAT_DEFINITIONS.map(definition => [definition.format, definition]))
const EXTENSION_FORMAT = new Map<string, DatasetFormat>()

for (const definition of FORMAT_DEFINITIONS) {
  for (const extension of definition.extensions) EXTENSION_FORMAT.set(extension, definition.format)
}

export const SUPPORTED_ACCEPT = [
  ...FORMAT_DEFINITIONS.flatMap(definition => [
    ...definition.extensions.map(extension => `.${extension}`),
    ...definition.acceptTypes,
  ]),
].join(',')

export const SUPPORTED_FORMATS_LABEL =
  'Parquet, CSV, TSV, JSON, NDJSON, Excel .xlsx, SQLite or DuckDB'

export function isTabularFormat(format: DatasetFormat): format is TabularFormat {
  return format !== 'parquet'
}

/** Formats whose Drive previews stream byte ranges instead of downloading on open. */
export function isStreamingTextFormat(
  format: DatasetFormat,
): format is 'csv' | 'tsv' | 'json' | 'ndjson' {
  return format === 'csv' || format === 'tsv' || format === 'json' || format === 'ndjson'
}

export function formatDefinition(format: DatasetFormat): FormatDefinition {
  return FORMAT_BY_ID.get(format) ?? FORMAT_DEFINITIONS[0]!
}

export function formatLabel(format: DatasetFormat): string {
  return formatDefinition(format).label
}

export function formatExtension(format: DatasetFormat): string {
  const definition = formatDefinition(format)
  return definition.extensions[0] ?? 'bin'
}

export function lowerExtension(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName
  const dot = base.lastIndexOf('.')
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : ''
}

export function stripFileExtension(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

/** Resolve a format from a file name extension. Returns null for unsupported names. */
export function detectFormatFromName(fileName: string): DatasetFormat | null {
  const extension = lowerExtension(fileName)
  if (!extension) return null
  if (extension === 'xls' || extension === 'xlsb') return null
  return EXTENSION_FORMAT.get(extension) ?? null
}

/** Resolve a supported Drive format from its file name (and MIME fallback). */
export function detectFormatFromDriveMetadata(
  fileName: string,
  mimeType: string,
): DatasetFormat | null {
  const byName = detectFormatFromName(fileName)
  if (byName) return byName
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (normalized === 'application/vnd.apache.parquet' || normalized === 'application/x-parquet') {
    return 'parquet'
  }
  if (normalized === 'text/csv') return 'csv'
  if (normalized === 'text/tab-separated-values') return 'tsv'
  if (normalized === 'application/json') return 'json'
  if (normalized === 'application/x-ndjson' || normalized === 'application/ndjson') return 'ndjson'
  if (normalized === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    return 'xlsx'
  }
  if (
    normalized === 'application/vnd.sqlite3' ||
    normalized === 'application/x-sqlite3' ||
    normalized === 'application/x-sqlite'
  ) {
    return 'sqlite'
  }
  return null
}

function startsWithBytes(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.length < signature.length) return false
  return signature.every((value, index) => bytes[index] === value)
}

function hasDuckDbMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[8] === 0x44 && // D
    bytes[9] === 0x55 && // U
    bytes[10] === 0x43 && // C
    bytes[11] === 0x4b // K
  )
}

const SQLITE_SIGNATURE = [
  0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00,
]

async function readSlice(file: Blob, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(start, end).arrayBuffer())
}

/**
 * Detect a local file's supported format from its name and a few magic bytes.
 * The file bytes are never uploaded; only small local slices are inspected.
 */
export async function detectLocalFormat(file: File): Promise<DatasetFormat> {
  if (file.size === 0) {
    throw new StorageError('invalid-argument', 'That file is empty.')
  }
  const extension = lowerExtension(file.name)
  if (extension === 'xls' || extension === 'xlsb') {
    throw new StorageError(
      'unsupported',
      'Legacy .xls and .xlsb workbooks are not supported. Save the workbook as .xlsx and try again.',
    )
  }
  const named = detectFormatFromName(file.name)
  if (named) {
    if (named === 'sqlite' && extension === 'db') {
      return detectDbContainerFormat(file)
    }
    if (named === 'parquet') {
      if (file.size < 12) {
        throw new StorageError('invalid-parquet', 'That file is too small to be a Parquet file.')
      }
      return named
    }
    return named
  }
  if (file.size < 12) {
    throw new StorageError(
      'unsupported',
      `Unsupported file type. Choose ${SUPPORTED_FORMATS_LABEL}.`,
    )
  }
  const header = await readSlice(file, 0, Math.min(64, file.size))
  const tail = await readSlice(file, Math.max(0, file.size - 4), file.size)
  if (hasDuckDbMagic(header)) return 'duckdb'
  if (startsWithBytes(header, SQLITE_SIGNATURE)) return 'sqlite'
  if (startsWithBytes(header, [0x50, 0x41, 0x52, 0x31]) || startsWithBytes(tail, [0x50, 0x41, 0x52, 0x31])) {
    return 'parquet'
  }
  throw new StorageError(
    'unsupported',
    `Unsupported file type. Choose ${SUPPORTED_FORMATS_LABEL}.`,
  )
}

export async function detectDbContainerFormat(file: File): Promise<'sqlite' | 'duckdb'> {
  const header = await readSlice(file, 0, Math.min(32, file.size))
  if (startsWithBytes(header, SQLITE_SIGNATURE)) return 'sqlite'
  if (hasDuckDbMagic(header)) return 'duckdb'
  throw new StorageError(
    'unsupported',
    'The .db file is neither a SQLite database nor a DuckDB database. Choose a supported file.',
  )
}
