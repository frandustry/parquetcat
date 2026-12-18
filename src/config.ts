const MIB = 1024 * 1024
const KIB = 1024

function readBoundedNumber(value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || value.trim() === '') return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.floor(parsed)))
}

const cacheMib = readBoundedNumber(import.meta.env.VITE_CACHE_MIB, 64, 4, 1024)
const readAheadKib = readBoundedNumber(import.meta.env.VITE_READ_AHEAD_KIB, 256, 0, 4096)
const concurrentRequests = readBoundedNumber(import.meta.env.VITE_MAX_CONCURRENT_REQUESTS, 4, 1, 8)
const driveSnapshotMib = readBoundedNumber(import.meta.env.VITE_DRIVE_SQL_SNAPSHOT_MIB, 128, 16, 2048)
const sqliteSnapshotMib = readBoundedNumber(import.meta.env.VITE_SQLITE_SNAPSHOT_MIB, 128, 16, 512)

export const config = {
  appName: 'ParquetCat',
  tagline: 'Query your data where it lives.',
  companyName: 'FRANDUSTRY LIMITED',
  companyNumber: '16337907',
  companyJurisdiction: 'England and Wales',
  supportEmail: (import.meta.env.VITE_SUPPORT_EMAIL || 'admin@frandustry.com').trim(),
  siteUrl: (import.meta.env.VITE_SITE_URL || 'https://parquetcat.frandustry.com').replace(/\/$/, ''),
  repositoryUrl: (
    import.meta.env.VITE_REPOSITORY_URL || 'https://github.com/frandustry/parquetcat'
  ).replace(/\/$/, ''),
  googleClientId: (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim(),

  limits: {
    /** Bytes retained by the bounded range cache for one open file. */
    cacheBytes: cacheMib * MIB,
    /** Extra bytes fetched after a miss, to serve adjacent reads. */
    readAheadBytes: readAheadKib * KIB,
    /** Maximum simultaneous remote range requests. */
    maxConcurrentRequests: concurrentRequests,
    /** Maximum HTTP body we will accept for a single range request. */
    maxResponseBytes: 96 * MIB,
    /** Maximum parquet footer bytes we will parse. */
    maxMetadataBytes: 64 * MIB,
    /** Initial footer fetch; hyparquet requests more if the footer is larger. */
    initialMetadataFetchBytes: 64 * KIB,
    /** Total remote bytes one preview operation may request. */
    previewByteBudget: 64 * MIB,
    /** Uncompressed column-chunk cap for a selected preview column. */
    maxSelectedColumnChunkUncompressedBytes: 512 * MIB,
    /** Sum of uncompressed bytes across selected preview row groups. */
    maxPreviewUncompressedBytes: 1024 * MIB,
    /** Hard caps used by the preview UI and worker. */
    maxPreviewRows: 500,
    defaultPreviewRows: 100,
    maxPreviewColumns: 500,
    /** Streaming preview for Drive text formats (CSV/TSV/JSON/NDJSON). */
    streamingChunkBytes: 512 * KIB,
    streamingInitialPreviewBytes: 8 * MIB,
    streamingPreviewByteBudget: 64 * MIB,
    maxStreamingPreviewRows: 5000,
    /** Result rows materialised for a SQL query. N+1 is fetched to detect truncation. */
    maxSqlRows: 5000,
    /** Supported export size equals the SQL result bound. */
    maxSqlExportRows: 5000,
    /** Above this Drive file size, SQL requires the disclosed explicit snapshot. */
    driveSqlSnapshotBytes: driveSnapshotMib * MIB,
    /** Drive full-snapshot formats (Excel/SQLite/DuckDB and SQL) are refused above this size. */
    driveTabularSnapshotBytes: driveSnapshotMib * MIB,
    /** SQLite files must be loaded into sql.js memory in full. */
    sqliteSnapshotBytes: sqliteSnapshotMib * MIB,
    /** Local XLSX workbook sheet metadata is read from the ZIP directory; above this size it is refused. */
    xlsxSheetScanBytes: 128 * MIB,
    /** Bounds on untrusted parquet metadata structures. */
    maxRowGroups: 100_000,
    maxSchemaElements: 100_000,
    maxSchemaDepth: 64,
    maxKeyValueMetadataBytes: 2 * MIB,
    maxRowGroupsSerialized: 1000,
    /** Range request retry behaviour. */
    maxRequestAttempts: 4,
    requestTimeoutMs: 30_000,
    retryBaseDelayMs: 400,
    retryMaxDelayMs: 8_000,
    /** Batching window for adjacent/overlapping range coalescing. */
    coalesceWindowMs: 8,
    coalesceGapBytes: 64 * KIB,
    maxMergedRequestBytes: 16 * MIB,
    /** Metadata request timeout for Drive. */
    driveMetadataTimeoutMs: 20_000,
    /** Maximum size of the URL-decoded Open-with state. */
    maxOpenStateBytes: 16 * KIB,
    maxOpenStateIds: 20,
  },
}

export type AppConfig = typeof config
