import { config } from '../config.js'
import { DiagnosticsStore } from '../diagnostics/store.js'
import { formatBytes } from '../utils/format.js'
import {
  GoogleDriveFile,
  type DriveFileMetadata,
} from '../storage/drive.js'
import { StorageError, isAuthError } from '../storage/types.js'
import type { PreviewRequest } from '../engines/parquet/types.js'
import {
  createDuckDbTabularBackend,
  type DuckDbTabularBackend,
} from '../engines/tabular/duckdbBackend.js'
import {
  createSqliteTabularBackend,
  type SqliteTabularBackend,
} from '../engines/tabular/sqliteBackend.js'
import type { TabularBackend } from '../engines/tabular/backend.js'
import type { SqlExecutionEngine } from '../engines/sql/types.js'
import type {
  DatasetTable,
  TabularColumn,
  TabularDatasetInfo,
  TabularFormat,
} from '../engines/tabular/types.js'
import { readXlsxSheetNames } from '../engines/tabular/xlsx.js'
import {
  detectCsvEncodingForFile,
  detectCsvEncodingFromSample,
  validateJsonEncodingForFile,
  validateJsonEncodingSample,
} from '../engines/tabular/encoding.js'
import { formatLabel } from '../formats.js'
import type {
  AnyDatasetInfo,
  DatasetOpenResponse,
  DatasetSession,
  DatasetSourceKind,
  PreviewResponse,
  SqlEngineKind,
} from './types.js'

const SNAPSHOT_CHUNK_BYTES = 8 * 1024 * 1024

function abortedError(): StorageError {
  return new StorageError('aborted', 'The operation was cancelled.')
}

async function readLocalBytes(
  file: File,
  maxBytes: number,
  label: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (file.size > maxBytes) {
    throw new StorageError(
      'resource-limit',
      `${label} files are limited to ${formatBytes(maxBytes)} in this browser. This file is ${formatBytes(file.size)}.`,
    )
  }
  if (signal?.aborted) throw abortedError()
  const buffer = await file.arrayBuffer()
  if (signal?.aborted) throw abortedError()
  return new Uint8Array(buffer)
}

async function xlsxSheetNames(bytes: Uint8Array): Promise<string[]> {
  return readXlsxSheetNames(bytes)
}

function formatWarnings(format: TabularFormat, sourceKind: DatasetSourceKind): string[] {
  const warnings: string[] = []
  if (format === 'csv' || format === 'tsv') {
    warnings.push(
      'Column names and types are inferred by DuckDB from a sample of the delimited text. Values that do not match the inferred types may become NULL or fail to parse.',
    )
  } else if (format === 'json' || format === 'ndjson') {
    warnings.push(
      'Column names and types are inferred by DuckDB from the JSON records. Heterogeneous records may be widened or rejected.',
    )
  } else if (format === 'xlsx') {
    warnings.push(
      'Column types are inferred from the first data row of each worksheet. Empty cells may become NULL, and legacy .xls files are not supported.',
    )
  } else if (format === 'sqlite') {
    warnings.push(
      'SQLite is opened read-only with sql.js. SQLite integers are represented as JavaScript numbers, so values beyond ±2^53 may lose precision.',
    )
  } else if (format === 'duckdb') {
    warnings.push(
      'The DuckDB file is attached read-only and must be compatible with DuckDB 1.4.3 storage. Newer database files may not open.',
    )
  }
  if (sourceKind === 'drive') {
    warnings.push(
      'Non-Parquet Drive files are downloaded in full into this tab’s memory instead of using byte-range previews.',
    )
  }
  return warnings
}

class TabularSession implements DatasetSession {
  readonly kind: DatasetSourceKind
  readonly format: TabularFormat
  readonly fileName: string
  readonly fileSize: number
  readonly diagnostics: DiagnosticsStore
  readonly driveMetadata: DriveFileMetadata | null
  readonly localFile: File | null
  readonly sqlEngine: SqlExecutionEngine
  readonly sqlEngineKind: SqlEngineKind
  readonly sqlPreloaded = true
  openResult: DatasetOpenResponse
  private readonly backend: TabularBackend
  private closed = false
  private readonly initialWarnings: string[]

  constructor(options: {
    kind: DatasetSourceKind
    format: TabularFormat
    fileName: string
    fileSize: number
    diagnostics: DiagnosticsStore
    backend: TabularBackend
    metadata: TabularDatasetInfo
    decodeMs: number
    durationMs: number
    driveMetadata: DriveFileMetadata | null
    localFile: File | null
  }) {
    this.kind = options.kind
    this.format = options.format
    this.fileName = options.fileName
    this.fileSize = options.fileSize
    this.diagnostics = options.diagnostics
    this.backend = options.backend
    this.sqlEngine = options.backend.sqlEngine
    this.sqlEngineKind = options.backend.engineKind
    this.driveMetadata = options.driveMetadata
    this.localFile = options.localFile
    this.initialWarnings = formatWarnings(options.format, options.kind)
    this.openResult = {
      metadata: options.metadata,
      decodeMs: options.decodeMs,
      durationMs: options.durationMs,
    }
  }

  private async buildMetadata(
    tables: DatasetTable[],
    active: DatasetTable,
    columns: TabularColumn[],
    numRows: bigint,
  ): Promise<TabularDatasetInfo> {
    return {
      kind: 'tabular',
      format: this.format,
      formatLabel: formatLabel(this.format),
      fileSize: this.fileSize,
      numRows,
      topLevelColumnCount: columns.length,
      leafColumnCount: columns.length,
      columns,
      tables,
      activeTable: active,
      engine: this.backend.engineKind,
      engineLabel: this.backend.engineLabel,
      warnings: this.initialWarnings,
      attachedAs: this.backend.attachedAs,
    }
  }

  readRaw(): Promise<Uint8Array> {
    return Promise.reject(
      new StorageError('unsupported', 'Direct byte reads are not available for this format.'),
    )
  }

  async preview(request: PreviewRequest, signal?: AbortSignal): Promise<PreviewResponse> {
    if (this.closed) throw new StorageError('closed', 'This dataset has been closed.')
    if (signal?.aborted) throw abortedError()
    const metadata = this.openResult.metadata as TabularDatasetInfo
    const started = performance.now()
    const result = await this.backend.previewActive(request, metadata.numRows)
    if (signal?.aborted) throw abortedError()
    return {
      result,
      decodeMs: 0,
      durationMs: performance.now() - started,
    }
  }

  async selectTable(tableId: string): Promise<AnyDatasetInfo> {
    if (this.closed) throw new StorageError('closed', 'This dataset has been closed.')
    const started = performance.now()
    await this.backend.selectTable(tableId)
    const active = this.backend.getActiveTable()
    if (!active) throw new Error('The selected table is not available.')
    const [columns, numRows] = await Promise.all([
      this.backend.describeActiveTable(),
      this.backend.countActiveRows(),
    ])
    const metadata = await this.buildMetadata(
      this.backend.listTables(),
      active,
      columns,
      numRows,
    )
    this.openResult = {
      metadata,
      decodeMs: 0,
      durationMs: performance.now() - started,
    }
    return metadata
  }

  cancel(): void {
    this.backend.cancel()
  }

  isAuthError(error: unknown): boolean {
    return isAuthError(error)
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.backend.close()
  }
}

interface BackendResult {
  backend: TabularBackend
  tables: DatasetTable[]
  extraWarnings: string[]
}

async function backendForLocal(
  file: File,
  format: TabularFormat,
  signal?: AbortSignal,
): Promise<BackendResult> {
  if (format === 'sqlite') {
    const bytes = await readLocalBytes(
      file,
      config.limits.sqliteSnapshotBytes,
      'SQLite',
      signal,
    )
    const backend = await createSqliteTabularBackend(bytes)
    return { backend, tables: backend.listTables(), extraWarnings: [] }
  }
  if (format === 'xlsx') {
    const bytes = await readLocalBytes(
      file,
      config.limits.xlsxSheetScanBytes,
      'Excel workbook',
      signal,
    )
    const sheetNames = await xlsxSheetNames(bytes)
    const backend: DuckDbTabularBackend = await createDuckDbTabularBackend(
      { kind: 'local', file },
      { format, sheetNames },
    )
    return { backend, tables: backend.listTables(), extraWarnings: [] }
  }
  let encoding: 'utf-8' | 'utf-16' | 'latin-1' | undefined
  const extraWarnings: string[] = []
  if (format === 'csv' || format === 'tsv') {
    const detected = await detectCsvEncodingForFile(file, signal)
    encoding = detected.encoding
    if (detected.warning) extraWarnings.push(detected.warning)
  } else if (format === 'json' || format === 'ndjson') {
    await validateJsonEncodingForFile(file, signal)
  }
  const backend = await createDuckDbTabularBackend(
    { kind: 'local', file },
    { format, ...(encoding ? { encoding } : {}) },
  )
  return { backend, tables: backend.listTables(), extraWarnings }
}

async function backendForSnapshot(
  bytes: Uint8Array,
  format: TabularFormat,
): Promise<BackendResult> {
  if (format === 'sqlite') {
    const backend: SqliteTabularBackend = await createSqliteTabularBackend(bytes)
    return { backend, tables: backend.listTables(), extraWarnings: [] }
  }
  let sheetNames: string[] | undefined
  if (format === 'xlsx') sheetNames = await xlsxSheetNames(bytes)
  let encoding: 'utf-8' | 'utf-16' | 'latin-1' | undefined
  const extraWarnings: string[] = []
  if (format === 'csv' || format === 'tsv') {
    const detected = detectCsvEncodingFromSample(bytes)
    encoding = detected.encoding
    if (detected.warning) extraWarnings.push(detected.warning)
  } else if (format === 'json' || format === 'ndjson') {
    validateJsonEncodingSample(bytes)
  }
  const backend: DuckDbTabularBackend = await createDuckDbTabularBackend(
    { kind: 'snapshot', bytes },
    {
      format,
      ...(sheetNames ? { sheetNames } : {}),
      ...(encoding ? { encoding } : {}),
    },
  )
  return { backend, tables: backend.listTables(), extraWarnings }
}

export async function openLocalTabularDataset(
  file: File,
  format: TabularFormat,
  signal?: AbortSignal,
): Promise<DatasetSession> {
  const started = performance.now()
  const diagnostics = new DiagnosticsStore()
  const backendResult = await backendForLocal(file, format, signal)
  try {
    const active = backendResult.backend.getActiveTable()
    if (!active) throw new Error('No table could be selected in this file.')
    const [columns, numRows] = await Promise.all([
      backendResult.backend.describeActiveTable(),
      backendResult.backend.countActiveRows(),
    ])
    const decodeMs = performance.now() - started
    const metadata: TabularDatasetInfo = {
      kind: 'tabular',
      format,
      formatLabel: formatLabel(format),
      fileSize: file.size,
      numRows,
      topLevelColumnCount: columns.length,
      leafColumnCount: columns.length,
      columns,
      tables: backendResult.tables,
      activeTable: active,
      engine: backendResult.backend.engineKind,
      engineLabel: backendResult.backend.engineLabel,
      warnings: [...formatWarnings(format, 'local'), ...backendResult.extraWarnings],
      attachedAs: backendResult.backend.attachedAs,
    }
    diagnostics.recordSnapshot({
      loaded: true,
      bytes: file.size,
      durationMs: decodeMs,
      kind: 'local',
    })
    return new TabularSession({
      kind: 'local',
      format,
      fileName: file.name,
      fileSize: file.size,
      diagnostics,
      backend: backendResult.backend,
      metadata,
      decodeMs,
      durationMs: performance.now() - started,
      driveMetadata: null,
      localFile: file,
    })
  } catch (error) {
    await backendResult.backend.close().catch(() => undefined)
    throw error
  }
}

export interface OpenDriveTabularOptions {
  metadata: DriveFileMetadata
  format: TabularFormat
  tokenProvider: () => string
  resourceKey?: string | undefined
  signal?: AbortSignal
}

export async function openDriveTabularDataset(
  options: OpenDriveTabularOptions,
): Promise<DatasetSession> {
  const started = performance.now()
  const diagnostics = new DiagnosticsStore()
  const { metadata } = options
  const maxBytes = config.limits.driveTabularSnapshotBytes
  if (metadata.size > maxBytes) {
    throw new StorageError(
      'resource-limit',
      `${formatLabel(options.format)} files from Google Drive are limited to ${formatBytes(maxBytes)} in this browser. This file is ${formatBytes(metadata.size)}.`,
    )
  }
  const snapshotStarted = performance.now()
  // Download with the Drive range adapter so per-request status/length checks,
  // retries and telemetry stay identical to the existing storage layer.
  const adapter = new GoogleDriveFile({
    metadata,
    tokenProvider: options.tokenProvider,
    ...(options.resourceKey ? { resourceKey: options.resourceKey } : {}),
    telemetry: diagnostics,
    maxAttempts: config.limits.maxRequestAttempts,
    requestTimeoutMs: config.limits.requestTimeoutMs,
    maxResponseBytes: config.limits.maxResponseBytes,
  })
  const bytes = new Uint8Array(metadata.size)
  let offset = 0
  try {
    while (offset < metadata.size) {
      if (options.signal?.aborted) throw abortedError()
      const length = Math.min(SNAPSHOT_CHUNK_BYTES, metadata.size - offset)
      const chunk = await adapter.read(offset, length, options.signal)
      if (chunk.byteLength !== length) {
        throw new StorageError(
          'invalid-range-response',
          `Google Drive returned ${chunk.byteLength} bytes instead of ${length}.`,
        )
      }
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
  } finally {
    await adapter.close().catch(() => undefined)
  }
  const snapshotDurationMs = performance.now() - snapshotStarted
  diagnostics.recordSnapshot({
    loaded: true,
    bytes: metadata.size,
    durationMs: snapshotDurationMs,
    kind: 'drive-snapshot',
  })
  const backendResult = await backendForSnapshot(bytes, options.format)
  try {
    const active = backendResult.backend.getActiveTable()
    if (!active) throw new Error('No table could be selected in this file.')
    const [columns, numRows] = await Promise.all([
      backendResult.backend.describeActiveTable(),
      backendResult.backend.countActiveRows(),
    ])
    const decodeMs = performance.now() - started
    const info: TabularDatasetInfo = {
      kind: 'tabular',
      format: options.format,
      formatLabel: formatLabel(options.format),
      fileSize: metadata.size,
      numRows,
      topLevelColumnCount: columns.length,
      leafColumnCount: columns.length,
      columns,
      tables: backendResult.tables,
      activeTable: active,
      engine: backendResult.backend.engineKind,
      engineLabel: backendResult.backend.engineLabel,
      warnings: [...formatWarnings(options.format, 'drive'), ...backendResult.extraWarnings],
      attachedAs: backendResult.backend.attachedAs,
    }
    return new TabularSession({
      kind: 'drive',
      format: options.format,
      fileName: metadata.name,
      fileSize: metadata.size,
      diagnostics,
      backend: backendResult.backend,
      metadata: info,
      decodeMs,
      durationMs: performance.now() - started,
      driveMetadata: metadata,
      localFile: null,
    })
  } catch (error) {
    await backendResult.backend.close().catch(() => undefined)
    throw error
  }
}
