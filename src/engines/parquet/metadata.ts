import {
  parquetMetadataAsync,
  parquetSchema,
  type ColumnMetaData,
  type FileMetaData,
  type SchemaElement,
  type SchemaTree,
  type Statistics,
} from 'hyparquet'
import { randomAccessAsyncBuffer } from '../../storage/asyncBuffer.js'
import { StorageError, type RandomAccessFile } from '../../storage/types.js'
import { readParquetFooterInfo } from './footer.js'
import { assertMetadataSafe, countSchemaElements, metadataWarnings } from './safety.js'
import type {
  CodecSummary,
  ColumnInfo,
  ColumnStatistics,
  DatasetInfo,
  KeyValueMetadata,
  ParquetSafetyLimits,
  RowGroupInfo,
  SchemaNode,
} from './types.js'

function singleLine(value: string, maxLength: number): string {
  let output = ''
  let truncated = false
  for (const character of value) {
    if (output.length >= maxLength - 1) {
      truncated = true
      break
    }
    const code = character.codePointAt(0) ?? 0
    if (code < 32 || code === 127) {
      switch (character) {
        case '\n':
          output += '\\n'
          break
        case '\r':
          output += '\\r'
          break
        case '\t':
          output += '\\t'
          break
        default:
          output += `\\u${code.toString(16).padStart(4, '0')}`
      }
    } else {
      output += character
    }
  }
  return truncated ? `${output.slice(0, Math.max(0, maxLength - 1))}…` : output
}

function hexPreview(bytes: Uint8Array, maxBytes = 32): string {
  const length = Math.min(bytes.length, maxBytes)
  let hex = ''
  for (let index = 0; index < length; index += 1) {
    hex += bytes[index]?.toString(16).padStart(2, '0') ?? '00'
  }
  return bytes.length > maxBytes ? `0x${hex}… (${bytes.length} bytes)` : `0x${hex}`
}

export function formatStatValue(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'string') return singleLine(value, 120)
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'NaN'
    if (value === Infinity) return 'Infinity'
    if (value === -Infinity) return '-Infinity'
    return String(value)
  }
  if (typeof value === 'boolean') return String(value)
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid date' : value.toISOString()
  }
  if (value instanceof Uint8Array) return hexPreview(value)
  try {
    return singleLine(JSON.stringify(value), 120)
  } catch {
    return String(value).slice(0, 120)
  }
}

export function describeLogicalType(element: SchemaElement): string | null {
  const logical = element.logical_type
  if (!logical) return null
  switch (logical.type) {
    case 'DECIMAL':
      return `DECIMAL(${logical.precision},${logical.scale})`
    case 'INTEGER':
      return `INTEGER(${logical.bitWidth}, ${logical.isSigned ? 'signed' : 'unsigned'})`
    case 'TIME':
      return `TIME(${logical.unit}, ${logical.isAdjustedToUTC ? 'UTC' : 'local'})`
    case 'TIMESTAMP':
      return `TIMESTAMP(${logical.unit}, ${logical.isAdjustedToUTC ? 'UTC' : 'local'})`
    case 'GEOMETRY':
      return logical.crs ? `GEOMETRY(${logical.crs})` : 'GEOMETRY'
    case 'GEOGRAPHY':
      return logical.crs ? `GEOGRAPHY(${logical.crs})` : 'GEOGRAPHY'
    default:
      return logical.type
  }
}

function schemaNode(tree: SchemaTree): SchemaNode {
  const { element } = tree
  return {
    name: element.name,
    path: [...tree.path],
    physicalType: element.type ?? null,
    logicalType: describeLogicalType(element),
    convertedType: element.converted_type ?? null,
    repetitionType: element.repetition_type ?? null,
    nullable: element.repetition_type !== 'REQUIRED',
    typeLength: element.type_length ?? null,
    precision: element.precision ?? null,
    scale: element.scale ?? null,
    fieldId: element.field_id ?? null,
    children: tree.children.map(schemaNode),
  }
}

function chunkStatistics(chunk: ColumnMetaData): Statistics | undefined {
  return chunk.statistics
}

function statisticsSummary(
  path: string[],
  rowGroupIndex: number,
  stats: Statistics,
): ColumnStatistics {
  return {
    rowGroupIndex,
    path,
    min: formatStatValue(stats.min_value ?? stats.min),
    max: formatStatValue(stats.max_value ?? stats.max),
    nullCount: stats.null_count ?? null,
    distinctCount: stats.distinct_count ?? null,
    minExact: stats.is_min_value_exact ?? null,
    maxExact: stats.is_max_value_exact ?? null,
  }
}

function columnInfo(
  tree: SchemaTree,
  metadata: FileMetaData,
): ColumnInfo {
  const name = tree.element.name
  const path = [...tree.path]
  const chunks: Array<{ rowGroupIndex: number; chunk: ColumnMetaData }> = []
  for (const [rowGroupIndex, group] of metadata.row_groups.entries()) {
    for (const column of group.columns) {
      const chunk = column.meta_data
      if (chunk?.path_in_schema[0] === name) {
        chunks.push({ rowGroupIndex, chunk })
      }
    }
  }

  let compressedBytes = 0n
  let uncompressedBytes = 0n
  let numValues = 0n
  const codecs = new Set<string>()
  const encodings = new Set<string>()
  let firstStats: ColumnStatistics | null = null
  let statisticsRowGroups = 0
  for (const { rowGroupIndex, chunk } of chunks) {
    compressedBytes += chunk.total_compressed_size
    uncompressedBytes += chunk.total_uncompressed_size
    numValues += chunk.num_values
    codecs.add(chunk.codec)
    for (const encoding of chunk.encodings) encodings.add(encoding)
    const stats = chunkStatistics(chunk)
    if (stats) {
      statisticsRowGroups += 1
      if (!firstStats) {
        firstStats = statisticsSummary(chunk.path_in_schema, rowGroupIndex, stats)
      }
    }
  }

  const nested = tree.children.length > 0
  const element = tree.element
  let warning: string | null = null
  if (!nested && element.converted_type === 'DECIMAL' && (element.precision ?? 0) > 15) {
    warning =
      'DECIMAL precision exceeds 15 digits. Hyparquet decodes decimals to JavaScript numbers, so preview digits may be rounded.'
  } else if (element.type === 'INT96') {
    warning = 'INT96 is deprecated. Preview converts this timestamp to a millisecond-precision Date.'
  } else if (
    !nested &&
    element.type === 'BYTE_ARRAY' &&
    !element.converted_type &&
    !element.logical_type
  ) {
    warning = 'Unannotated BYTE_ARRAY. Preview renders it as binary instead of assuming text.'
  } else if (
    element.logical_type?.type === 'TIMESTAMP' &&
    (element.logical_type.unit === 'MICROS' || element.logical_type.unit === 'NANOS')
  ) {
    warning =
      'Preview timestamps use JavaScript Dates (millisecond precision); microsecond or nanosecond digits are not shown.'
  }

  return {
    name,
    path,
    physicalType: element.type ?? null,
    logicalType: describeLogicalType(element),
    convertedType: element.converted_type ?? null,
    repetitionType: element.repetition_type ?? null,
    nullable: element.repetition_type !== 'REQUIRED',
    nested,
    typeLength: element.type_length ?? null,
    precision: element.precision ?? null,
    scale: element.scale ?? null,
    codecs: [...codecs].sort(),
    encodings: [...encodings].sort(),
    compressedBytes,
    uncompressedBytes,
    numValues,
    statistics: firstStats,
    statisticsRowGroups,
    warning,
  }
}

function codecSummaries(metadata: FileMetaData): CodecSummary[] {
  const map = new Map<string, CodecSummary>()
  for (const group of metadata.row_groups) {
    for (const column of group.columns) {
      const chunk = column.meta_data
      if (!chunk) continue
      const existing = map.get(chunk.codec)
      if (existing) {
        existing.chunks += 1
        existing.compressedBytes += chunk.total_compressed_size
        existing.uncompressedBytes += chunk.total_uncompressed_size
      } else {
        map.set(chunk.codec, {
          codec: chunk.codec,
          chunks: 1,
          compressedBytes: chunk.total_compressed_size,
          uncompressedBytes: chunk.total_uncompressed_size,
        })
      }
    }
  }
  return [...map.values()].sort((a, b) => a.codec.localeCompare(b.codec))
}

function rowGroupInfos(metadata: FileMetaData, limits: ParquetSafetyLimits): {
  rowGroups: RowGroupInfo[]
  truncated: boolean
} {
  const rowGroups: RowGroupInfo[] = []
  const limit = Math.min(metadata.row_groups.length, limits.maxRowGroupsSerialized)
  for (let index = 0; index < limit; index += 1) {
    const group = metadata.row_groups[index]
    if (!group) continue
    let compressedBytes = 0n
    let uncompressedBytes = 0n
    for (const column of group.columns) {
      if (!column.meta_data) continue
      compressedBytes += column.meta_data.total_compressed_size
      uncompressedBytes += column.meta_data.total_uncompressed_size
    }
    rowGroups.push({
      index,
      numRows: group.num_rows,
      compressedBytes,
      uncompressedBytes,
      leafColumnCount: group.columns.length,
    })
  }
  return { rowGroups, truncated: metadata.row_groups.length > limit }
}

function keyValueMetadata(metadata: FileMetaData, limits: ParquetSafetyLimits): {
  values: KeyValueMetadata[]
  truncated: boolean
} {
  const values: KeyValueMetadata[] = []
  let total = 0
  let truncated = false
  for (const entry of metadata.key_value_metadata ?? []) {
    const key = singleLine(entry.key, 500)
    const value = singleLine(entry.value ?? '', 4000)
    if (entry.key.length > 500 || (entry.value ?? '').length > 4000) truncated = true
    const size = key.length + value.length
    if (total + size > limits.maxKeyValueMetadataBytes) {
      truncated = true
      break
    }
    total += size
    values.push({ key, value })
    if (values.length >= 200) {
      truncated = true
      break
    }
  }
  return { values, truncated }
}

export interface ParsedDataset {
  info: DatasetInfo
  metadata: FileMetaData
  schemaTree: SchemaTree
  decodedBytes: number
}

/**
 * Read and summarize the parquet footer. No data pages are read or decompressed.
 */
export async function readDatasetMetadata(
  file: RandomAccessFile,
  limits: ParquetSafetyLimits,
  options: { signal?: AbortSignal; onBytes?: (bytes: number) => void } = {},
): Promise<ParsedDataset> {
  const footer = await readParquetFooterInfo(file, limits, options.signal)
  let decodedBytes = 0
  const asyncBuffer = randomAccessAsyncBuffer(file, {
    maxBytes:
      limits.maxMetadataBytes + limits.initialMetadataFetchBytes + 4096,
    ...(options.signal ? { signal: options.signal } : {}),
    onBytes: bytes => {
      decodedBytes += bytes
      options.onBytes?.(bytes)
    },
  })

  let metadata: FileMetaData
  try {
    metadata = await parquetMetadataAsync(asyncBuffer, {
      initialFetchSize: limits.initialMetadataFetchBytes,
    })
  } catch (error) {
    if (error instanceof StorageError) throw error
    throw new StorageError(
      'invalid-parquet',
      'The Parquet footer could not be decoded. The file may be malformed.',
      { cause: error, detail: error instanceof Error ? error.message : undefined },
    )
  }

  assertMetadataSafe(metadata, limits)
  let tree: SchemaTree
  try {
    tree = parquetSchema(metadata)
  } catch (error) {
    throw new StorageError('invalid-parquet', 'The Parquet schema is malformed.', {
      cause: error,
    })
  }

  const topLevelNames = new Set<string>()
  for (const child of tree.children) {
    if (topLevelNames.has(child.element.name)) {
      throw new StorageError(
        'invalid-parquet',
        `The Parquet schema contains duplicate top-level column "${child.element.name}".`,
      )
    }
    topLevelNames.add(child.element.name)
  }

  const warnings = metadataWarnings(metadata, tree, limits)
  const leafCount = countSchemaElements(tree).leaves
  const columns = tree.children.map(child => columnInfo(child, metadata))
  const codecs = codecSummaries(metadata)
  const { rowGroups, truncated: rowGroupsTruncated } = rowGroupInfos(metadata, limits)
  const { values: kv, truncated: keyValueMetadataTruncated } = keyValueMetadata(metadata, limits)

  if (columns.some(column => column.warning?.includes('DECIMAL precision'))) {
    warnings.push(
      'One or more DECIMAL columns have more than 15 digits of precision. Preview values may be rounded by hyparquet’s number conversion; INT64 values remain exact.',
    )
  }
  if (columns.some(column => column.warning?.includes('millisecond precision'))) {
    warnings.push(
      'Preview timestamps are displayed with millisecond precision. SQL results preserve microseconds where DuckDB and the browser bridge provide them.',
    )
  }
  const schema = tree.children.map(schemaNode)
  const createdBy =
    metadata.created_by === undefined ? null : singleLine(metadata.created_by, 500)

  const info: DatasetInfo = {
    fileSize: file.size,
    numRows: metadata.num_rows,
    topLevelColumnCount: tree.children.length,
    leafColumnCount: leafCount,
    numRowGroups: metadata.row_groups.length,
    parquetVersion: metadata.version,
    createdBy,
    metadataLength: footer.metadataLength,
    schema,
    columns,
    codecs,
    rowGroups,
    rowGroupsTruncated,
    keyValueMetadata: kv,
    keyValueMetadataTruncated,
    warnings,
  }
  return { info, metadata, schemaTree: tree, decodedBytes }
}
