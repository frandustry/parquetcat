import { parquetReadObjects, type FileMetaData, type SchemaTree } from 'hyparquet'
import { compressors } from 'hyparquet-compressors'
import { randomAccessAsyncBuffer } from '../../storage/asyncBuffer.js'
import { StorageError, type RandomAccessFile } from '../../storage/types.js'
import { assertPreviewSafe } from './safety.js'
import type {
  Cell,
  DatasetInfo,
  ParquetSafetyLimits,
  PreviewColumnType,
  PreviewRequest,
  PreviewResult,
} from './types.js'
import { formatCell } from './value.js'

function previewColumn(info: DatasetInfo, name: string): PreviewColumnType {
  const column = info.columns.find(candidate => candidate.name === name)
  const logical = column?.logicalType ?? ''
  const converted = column?.convertedType ?? ''
  return {
    name,
    physicalType: column?.physicalType ?? null,
    logicalType: column?.logicalType ?? null,
    convertedType: column?.convertedType ?? null,
    precision: column?.precision ?? null,
    scale: column?.scale ?? null,
    isDate: logical === 'DATE' || converted === 'DATE',
    isTimestamp: logical.startsWith('TIMESTAMP') || converted.startsWith('TIMESTAMP'),
    warning: column?.warning ?? null,
  }
}

export async function readPreviewRows(
  file: RandomAccessFile,
  metadata: FileMetaData,
  tree: SchemaTree,
  info: DatasetInfo,
  limits: ParquetSafetyLimits,
  request: PreviewRequest,
  options: { signal?: AbortSignal } = {},
): Promise<PreviewResult> {
  const range = assertPreviewSafe(metadata, tree, request, limits)
  const columns = request.columns.map(name => previewColumn(info, name))
  const columnByName = new Map(columns.map(column => [column.name, column]))
  if (range.start === range.end) {
    return {
      offset: range.start,
      availableRows: metadata.num_rows,
      columnNames: [...request.columns],
      columns,
      rows: [],
      clamped: range.clamped,
      decodedBytes: 0,
    }
  }

  let decodedBytes = 0
  const asyncBuffer = randomAccessAsyncBuffer(file, {
    maxBytes: limits.maxPreviewByteBudget,
    ...(options.signal ? { signal: options.signal } : {}),
    onBytes: bytes => {
      decodedBytes += bytes
    },
  })

  let rawRows: Array<Record<string, unknown>>
  try {
    rawRows = await parquetReadObjects({
      file: asyncBuffer,
      metadata,
      columns: [...request.columns],
      rowStart: range.start,
      rowEnd: range.end,
      useOffsetIndex: true,
      compressors,
      utf8: false,
    })
  } catch (error) {
    if (error instanceof StorageError) throw error
    throw new StorageError(
      'invalid-parquet',
      'The selected rows could not be decoded. The file may be truncated, malformed or use an unsupported codec.',
      { cause: error, detail: error instanceof Error ? error.message : undefined },
    )
  }

  if (rawRows.length !== range.end - range.start) {
    throw new StorageError(
      'invalid-parquet',
      `ParquetCat expected ${range.end - range.start} rows but decoded ${rawRows.length}. The file may be truncated.`,
    )
  }

  const rows = rawRows.map(raw => {
    const row: Record<string, Cell> = {}
    for (const name of request.columns) {
      row[name] = formatCell(raw[name], columnByName.get(name))
    }
    return row
  })

  return {
    offset: range.start,
    availableRows: metadata.num_rows,
    columnNames: [...request.columns],
    columns,
    rows,
    clamped: range.clamped,
    decodedBytes,
  }
}
