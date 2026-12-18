export interface ParquetSafetyLimits {
  maxMetadataBytes: number
  initialMetadataFetchBytes: number
  maxRowGroups: number
  maxSchemaElements: number
  maxSchemaDepth: number
  maxKeyValueMetadataBytes: number
  maxRowGroupsSerialized: number
  maxPreviewByteBudget: number
  maxPreviewRows: number
  maxPreviewColumns: number
  maxSelectedColumnChunkUncompressedBytes: number
  maxPreviewUncompressedBytes: number
}

export interface SchemaNode {
  name: string
  path: string[]
  physicalType: string | null
  logicalType: string | null
  convertedType: string | null
  repetitionType: string | null
  nullable: boolean
  typeLength: number | null
  precision: number | null
  scale: number | null
  fieldId: number | null
  children: SchemaNode[]
}

export interface ColumnStatistics {
  rowGroupIndex: number
  path: string[]
  min: string | null
  max: string | null
  nullCount: bigint | null
  distinctCount: bigint | null
  minExact: boolean | null
  maxExact: boolean | null
}

export interface ColumnInfo {
  name: string
  path: string[]
  physicalType: string | null
  logicalType: string | null
  convertedType: string | null
  repetitionType: string | null
  nullable: boolean
  nested: boolean
  typeLength: number | null
  precision: number | null
  scale: number | null
  codecs: string[]
  encodings: string[]
  compressedBytes: bigint
  uncompressedBytes: bigint
  numValues: bigint
  statistics: ColumnStatistics | null
  statisticsRowGroups: number
  warning: string | null
}

export interface CodecSummary {
  codec: string
  chunks: number
  compressedBytes: bigint
  uncompressedBytes: bigint
}

export interface RowGroupInfo {
  index: number
  numRows: bigint
  compressedBytes: bigint
  uncompressedBytes: bigint
  leafColumnCount: number
}

export interface KeyValueMetadata {
  key: string
  value: string
}

export interface DatasetInfo {
  fileSize: number
  numRows: bigint
  topLevelColumnCount: number
  leafColumnCount: number
  numRowGroups: number
  parquetVersion: number
  createdBy: string | null
  metadataLength: number
  schema: SchemaNode[]
  columns: ColumnInfo[]
  codecs: CodecSummary[]
  rowGroups: RowGroupInfo[]
  rowGroupsTruncated: boolean
  keyValueMetadata: KeyValueMetadata[]
  keyValueMetadataTruncated: boolean
  warnings: string[]
}

export type Cell =
  | { kind: 'null' }
  | { kind: 'string'; text: string; copyValue: string }
  | { kind: 'number'; text: string; copyValue: string }
  | { kind: 'bigint'; text: string; copyValue: string }
  | { kind: 'boolean'; text: 'true' | 'false'; copyValue: 'true' | 'false' }
  | { kind: 'timestamp'; text: string; copyValue: string }
  | { kind: 'binary'; text: string; copyValue: string; byteLength: number; detail: string }
  | { kind: 'nested'; text: string; copyValue: string; detail: string }

export interface PreviewColumnType {
  name: string
  physicalType: string | null
  logicalType: string | null
  convertedType: string | null
  precision: number | null
  scale: number | null
  isDate: boolean
  isTimestamp: boolean
  warning: string | null
}

export interface PreviewRequest {
  offset: number
  limit: number
  columns: string[]
}

export interface PreviewResult {
  offset: number
  availableRows: bigint
  columnNames: string[]
  columns: PreviewColumnType[]
  rows: Record<string, Cell>[]
  /** True when the requested end exceeded the last row and was clamped. */
  clamped: boolean
  /** Logical bytes requested by hyparquet for this preview. */
  decodedBytes: number
  /** Streaming previews only: more rows can be fetched beyond the loaded set. */
  hasMore?: boolean
  /** Streaming previews only: whether availableRows is an exact total. */
  totalRowsKnown?: boolean
}

export interface SerializedError {
  code: string
  message: string
  detail?: string
}

export type WorkerRequest =
  | {
      type: 'open'
      operationId: number
      fileName: string
      fileSize: number
      limits: ParquetSafetyLimits
    }
  | {
      type: 'preview'
      operationId: number
      request: PreviewRequest
    }
  | { type: 'cancel'; operationId: number }
  | { type: 'close' }
  | { type: 'read-response'; id: number; data: ArrayBuffer; operationId: number }
  | {
      type: 'read-error'
      id: number
      operationId: number
      error: SerializedError
    }

export type WorkerResponse =
  | { type: 'read-request'; id: number; operationId: number; offset: number; length: number }
  | {
      type: 'metadata'
      operationId: number
      metadata: DatasetInfo
      decodeMs: number
    }
  | { type: 'preview'; operationId: number; result: PreviewResult; decodeMs: number }
  | {
      type: 'error'
      operationId: number
      error: SerializedError
    }
  | {
      type: 'cancelled'
      operationId: number
    }
