import type { DiagnosticsStore } from '../diagnostics/store.js'
import type {
  DatasetInfo as ParquetDatasetInfo,
  PreviewRequest,
  PreviewResult,
} from '../engines/parquet/types.js'
import type { SqlEngineKind, SqlExecutionEngine } from '../engines/sql/types.js'
import type { DatasetFormat, TabularDatasetInfo, TabularFormat } from '../engines/tabular/types.js'
import type { TextEncoding } from '../engines/tabular/encoding.js'
import type { DriveFileMetadata } from '../storage/drive.js'

export type AnyDatasetInfo = ParquetDatasetInfo | TabularDatasetInfo

export interface DatasetOpenResponse {
  metadata: AnyDatasetInfo
  decodeMs: number
  durationMs: number
}

export interface PreviewResponse {
  result: PreviewResult
  decodeMs: number
  durationMs: number
}

export type DatasetSourceKind = 'local' | 'drive'
export type { SqlEngineKind } from '../engines/sql/types.js'

export function isTabularInfo(info: AnyDatasetInfo): info is TabularDatasetInfo {
  return 'kind' in info && info.kind === 'tabular'
}

export interface DatasetSession {
  readonly kind: DatasetSourceKind
  readonly format: DatasetFormat
  readonly fileName: string
  readonly fileSize: number
  readonly diagnostics: DiagnosticsStore
  readonly openResult: DatasetOpenResponse
  readonly driveMetadata: DriveFileMetadata | null
  readonly localFile: File | null
  /** A pre-loaded SQL engine for non-Parquet formats; null for Parquet (SQL loads lazily). */
  readonly sqlEngine: SqlExecutionEngine | null
  readonly sqlEngineKind: SqlEngineKind | null
  readonly sqlPreloaded: boolean
  /** Options used when the SQL tab loads a full snapshot for a streaming Drive file. */
  readonly sqlSnapshotOptions?: { format: TabularFormat; encoding?: TextEncoding } | null
  readRaw(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array>
  preview(request: PreviewRequest, signal?: AbortSignal): Promise<PreviewResponse>
  cancel(): void
  /** Switch the active table/sheet for multi-table formats and return fresh metadata. */
  selectTable?(tableId: string): Promise<AnyDatasetInfo>
  close(): Promise<void>
  isAuthError(error: unknown): boolean
}
