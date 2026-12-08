import { config } from '../config.js'
import { DiagnosticsStore } from '../diagnostics/store.js'
import { ParquetClient, type OpenResponse, type PreviewResponse } from '../engines/parquet/client.js'
import type { ParquetSafetyLimits, PreviewRequest } from '../engines/parquet/types.js'
import { CachingRandomAccessFile } from '../storage/caching.js'
import {
  GoogleDriveFile,
  type DriveFileMetadata,
} from '../storage/drive.js'
import { LocalFile } from '../storage/local.js'
import { isAuthError as isStorageAuthError, type RandomAccessFile } from '../storage/types.js'

export const parquetLimits: ParquetSafetyLimits = {
  maxMetadataBytes: config.limits.maxMetadataBytes,
  initialMetadataFetchBytes: config.limits.initialMetadataFetchBytes,
  maxRowGroups: config.limits.maxRowGroups,
  maxSchemaElements: config.limits.maxSchemaElements,
  maxSchemaDepth: config.limits.maxSchemaDepth,
  maxKeyValueMetadataBytes: config.limits.maxKeyValueMetadataBytes,
  maxRowGroupsSerialized: config.limits.maxRowGroupsSerialized,
  maxPreviewByteBudget: config.limits.previewByteBudget,
  maxPreviewRows: config.limits.maxPreviewRows,
  maxPreviewColumns: config.limits.maxPreviewColumns,
  maxSelectedColumnChunkUncompressedBytes:
    config.limits.maxSelectedColumnChunkUncompressedBytes,
  maxPreviewUncompressedBytes: config.limits.maxPreviewUncompressedBytes,
}

export type DatasetSourceKind = 'local' | 'drive'

export interface DatasetSession {
  readonly kind: DatasetSourceKind
  readonly fileName: string
  readonly fileSize: number
  readonly diagnostics: DiagnosticsStore
  readonly openResult: OpenResponse
  readonly driveMetadata: DriveFileMetadata | null
  readonly localFile: File | null
  readRaw(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array>
  preview(request: PreviewRequest, signal?: AbortSignal): Promise<PreviewResponse>
  cancel(): void
  close(): Promise<void>
  isAuthError(error: unknown): boolean
}

class Session implements DatasetSession {
  readonly kind: DatasetSourceKind
  readonly fileName: string
  readonly fileSize: number
  readonly diagnostics: DiagnosticsStore
  readonly openResult: OpenResponse
  readonly driveMetadata: DriveFileMetadata | null
  readonly localFile: File | null
  private readonly file: CachingRandomAccessFile
  private readonly adapter: RandomAccessFile
  private readonly client: ParquetClient
  private closed = false

  constructor(options: {
    kind: DatasetSourceKind
    file: CachingRandomAccessFile
    adapter: RandomAccessFile
    client: ParquetClient
    diagnostics: DiagnosticsStore
    openResult: OpenResponse
    driveMetadata: DriveFileMetadata | null
    localFile: File | null
  }) {
    this.kind = options.kind
    this.file = options.file
    this.adapter = options.adapter
    this.client = options.client
    this.diagnostics = options.diagnostics
    this.openResult = options.openResult
    this.driveMetadata = options.driveMetadata
    this.localFile = options.localFile
    this.fileName = options.file.name
    this.fileSize = options.file.size
  }

  readRaw(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    if (this.closed) {
      return Promise.reject(new Error('This dataset has been closed.'))
    }
    return this.adapter.read(offset, length, signal)
  }

  preview(request: PreviewRequest, signal?: AbortSignal): Promise<PreviewResponse> {
    if (this.closed) {
      return Promise.reject(new Error('This dataset has been closed.'))
    }
    return this.client.preview(request, signal)
  }

  cancel(): void {
    this.client.cancel()
  }

  isAuthError(error: unknown): boolean {
    return isStorageAuthError(error)
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.client.close()
    await this.file.close()
  }
}

function cachingOptions(diagnostics: DiagnosticsStore) {
  return {
    cacheBytes: config.limits.cacheBytes,
    readAheadBytes: config.limits.readAheadBytes,
    maxConcurrentRequests: config.limits.maxConcurrentRequests,
    coalesceWindowMs: config.limits.coalesceWindowMs,
    maxMergedRequestBytes: config.limits.maxMergedRequestBytes,
    telemetry: diagnostics,
  }
}

async function initialize(
  kind: DatasetSourceKind,
  adapter: RandomAccessFile,
  diagnostics: DiagnosticsStore,
  driveMetadata: DriveFileMetadata | null,
  localFile: File | null,
  signal?: AbortSignal,
): Promise<DatasetSession> {
  const file = new CachingRandomAccessFile(adapter, cachingOptions(diagnostics))
  const client = new ParquetClient(file, { limits: parquetLimits })
  try {
    const openResult = await client.open(signal)
    return new Session({
      kind,
      file,
      adapter,
      client,
      diagnostics,
      openResult,
      driveMetadata,
      localFile,
    })
  } catch (error) {
    await client.close()
    await file.close()
    throw error
  }
}

export async function openLocalDataset(file: File, signal?: AbortSignal): Promise<DatasetSession> {
  const adapter = new LocalFile(file, file.name)
  return initialize('local', adapter, new DiagnosticsStore(), null, file, signal)
}

export interface OpenDriveDatasetOptions {
  metadata: DriveFileMetadata
  tokenProvider: () => string
  resourceKey?: string | undefined
  signal?: AbortSignal
}

export async function openDriveDataset(
  options: OpenDriveDatasetOptions,
): Promise<DatasetSession> {
  const diagnostics = new DiagnosticsStore()
  const adapter = new GoogleDriveFile({
    metadata: options.metadata,
    tokenProvider: options.tokenProvider,
    ...(options.resourceKey ? { resourceKey: options.resourceKey } : {}),
    telemetry: diagnostics,
    maxAttempts: config.limits.maxRequestAttempts,
    requestTimeoutMs: config.limits.requestTimeoutMs,
    maxResponseBytes: config.limits.maxResponseBytes,
  })
  return initialize('drive', adapter, diagnostics, options.metadata, null, options.signal)
}
