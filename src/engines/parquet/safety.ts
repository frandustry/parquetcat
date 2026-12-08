import type { FileMetaData, SchemaTree } from 'hyparquet'
import { StorageError } from '../../storage/types.js'
import type { ParquetSafetyLimits, PreviewRequest } from './types.js'

const MAX_SAFE_ROWS = BigInt(Number.MAX_SAFE_INTEGER)

export function countSchemaElements(tree: SchemaTree): { elements: number; depth: number; leaves: number } {
  let elements = 0
  let leaves = 0
  let depth = 0
  const stack: Array<{ node: SchemaTree; level: number }> = [{ node: tree, level: 0 }]
  while (stack.length > 0) {
    const entry = stack.pop()
    if (!entry) break
    elements += 1
    depth = Math.max(depth, entry.level)
    if (entry.node.children.length === 0) leaves += 1
    for (const child of entry.node.children) {
      stack.push({ node: child, level: entry.level + 1 })
    }
  }
  return { elements, depth, leaves }
}

export function rowGroupRanges(
  metadata: FileMetaData,
): Array<{ index: number; start: bigint; end: bigint }> {
  let cursor = 0n
  return metadata.row_groups.map((group, index) => {
    const start = cursor
    cursor += group.num_rows
    return { index, start, end: cursor }
  })
}

/**
 * Structural validation before any footer summary is trusted. This rejects
 * obviously inconsistent metadata but leaves legitimate huge row counts
 * available for metadata display (preview then refuses unsafe row indexes).
 */
export function assertMetadataSafe(metadata: FileMetaData, limits: ParquetSafetyLimits): void {
  if (metadata.num_rows < 0n) {
    throw new StorageError('invalid-parquet', 'The Parquet footer declares a negative row count.')
  }
  if (metadata.row_groups.length > limits.maxRowGroups) {
    throw new StorageError(
      'resource-limit',
      `This file has ${metadata.row_groups.length} row groups, above the ${limits.maxRowGroups}-group safety limit.`,
    )
  }
  let rowGroupsTotal = 0n
  for (const [index, group] of metadata.row_groups.entries()) {
    if (group.num_rows < 0n) {
      throw new StorageError(
        'invalid-parquet',
        `Row group ${index} declares a negative row count.`,
      )
    }
    for (const column of group.columns) {
      const chunk = column.meta_data
      if (!chunk) continue
      if (chunk.total_compressed_size < 0n || chunk.total_uncompressed_size < 0n) {
        throw new StorageError(
          'invalid-parquet',
          `Row group ${index} contains a column chunk with a negative size.`,
        )
      }
    }
    rowGroupsTotal += group.num_rows
  }
  if (rowGroupsTotal !== metadata.num_rows) {
    throw new StorageError(
      'invalid-parquet',
      'The Parquet footer is inconsistent: row-group row counts do not add up to the file row count.',
      { detail: `Row groups total ${rowGroupsTotal}, footer declares ${metadata.num_rows}.` },
    )
  }
  if (metadata.schema.length > limits.maxSchemaElements) {
    throw new StorageError(
      'resource-limit',
      `This file's schema has ${metadata.schema.length} elements, above the ${limits.maxSchemaElements}-element safety limit.`,
    )
  }
}

export function metadataWarnings(
  metadata: FileMetaData,
  tree: SchemaTree,
  limits: ParquetSafetyLimits,
): string[] {
  const warnings: string[] = []
  const { depth } = countSchemaElements(tree)
  if (depth > limits.maxSchemaDepth) {
    throw new StorageError(
      'resource-limit',
      `The schema nesting depth (${depth}) exceeds the ${limits.maxSchemaDepth}-level limit.`,
    )
  }
  if (metadata.num_rows > MAX_SAFE_ROWS) {
    warnings.push(
      'The row count exceeds JavaScript’s safe integer range. Metadata is shown exactly, but interactive preview is unavailable.',
    )
  }
  if (metadata.row_groups.length > limits.maxRowGroupsSerialized) {
    warnings.push(
      `Only the first ${limits.maxRowGroupsSerialized} row groups are listed below. File-wide totals include every row group.`,
    )
  }
  if (metadata.created_by && metadata.created_by.length > 500) {
    warnings.push('The creator string was truncated for display.')
  }
  const int96 = metadata.schema.filter(element => element.type === 'INT96')
  if (int96.length > 0) {
    warnings.push(
      `${int96.length} deprecated INT96 timestamp column${int96.length === 1 ? '' : 's'} detected. Preview converts them to millisecond-precision dates.`,
    )
  }
  return warnings
}

export function selectedPreviewRange(
  metadata: FileMetaData,
  request: PreviewRequest,
  limits: ParquetSafetyLimits,
): { start: number; end: number; clamped: boolean } {
  if (!Number.isSafeInteger(request.offset) || request.offset < 0) {
    throw new StorageError('invalid-argument', 'The preview row offset is invalid.')
  }
  if (
    !Number.isSafeInteger(request.limit) ||
    request.limit < 1 ||
    request.limit > limits.maxPreviewRows
  ) {
    throw new StorageError(
      'invalid-argument',
      `Preview page sizes must be between 1 and ${limits.maxPreviewRows} rows.`,
    )
  }
  if (
    request.columns.length < 1 ||
    request.columns.length > limits.maxPreviewColumns ||
    new Set(request.columns).size !== request.columns.length
  ) {
    throw new StorageError(
      'invalid-argument',
      `Select between 1 and ${limits.maxPreviewColumns} unique columns.`,
    )
  }
  if (metadata.num_rows > MAX_SAFE_ROWS) {
    throw new StorageError(
      'resource-limit',
      'Interactive preview is unavailable because the row count exceeds the safe integer range.',
    )
  }
  const totalRows = Number(metadata.num_rows)
  const start = request.offset
  const requestedEnd = start + request.limit
  if (!Number.isSafeInteger(requestedEnd)) {
    throw new StorageError('invalid-argument', 'The preview row range is too large.')
  }
  const end = Math.min(totalRows, requestedEnd)
  if (start > totalRows) {
    throw new StorageError('invalid-argument', 'The preview starts after the last row.')
  }
  return { start, end, clamped: end !== requestedEnd }
}

/** Check selected column chunks before decompression, not after. */
export function assertPreviewSafe(
  metadata: FileMetaData,
  tree: SchemaTree,
  request: PreviewRequest,
  limits: ParquetSafetyLimits,
): { start: number; end: number; clamped: boolean } {
  const range = selectedPreviewRange(metadata, request, limits)
  const topLevel = new Set(tree.children.map(child => child.element.name))
  for (const column of request.columns) {
    if (!topLevel.has(column)) {
      throw new StorageError('invalid-argument', `Column "${column}" is not present in this file.`)
    }
  }
  if (range.start === range.end) return range

  const selected = new Set(request.columns)
  let selectedUncompressed = 0
  let cursor = 0n
  for (const [index, group] of metadata.row_groups.entries()) {
    const groupStart = cursor
    const groupEnd = cursor + group.num_rows
    cursor = groupEnd
    if (groupEnd <= BigInt(range.start) || groupStart >= BigInt(range.end)) continue

    for (const column of group.columns) {
      const chunk = column.meta_data
      if (!chunk) continue
      const top = chunk.path_in_schema[0]
      if (!top || !selected.has(top)) continue
      const uncompressed = chunk.total_uncompressed_size
      if (uncompressed > BigInt(limits.maxSelectedColumnChunkUncompressedBytes)) {
        throw new StorageError(
          'resource-limit',
          `Column "${top}" has a ${uncompressed.toString()}-byte uncompressed chunk in row group ${index}, above the safety limit.`,
        )
      }
      selectedUncompressed += Number(uncompressed > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : uncompressed)
      if (selectedUncompressed > limits.maxPreviewUncompressedBytes) {
        throw new StorageError(
          'resource-limit',
          `This preview would decompress more than the ${limits.maxPreviewUncompressedBytes}-byte safety limit. Reduce the page size or select fewer columns.`,
        )
      }
    }
  }
  return range
}
