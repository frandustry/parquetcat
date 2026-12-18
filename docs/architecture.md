# Architecture

ParquetCat is a static single-page application. There is no application backend,
no server-side database, no server-side computation and no application-level
telemetry. All dataset processing happens inside the browser tab. It opens
Parquet, CSV, TSV, JSON, NDJSON, Excel .xlsx, SQLite and DuckDB files. Consent-gated
page analytics is handled outside the app bundle at Cloudflare's edge by
Cloudflare Zaraz, which forwards page views to Google Analytics 4 with URL query
parameters removed.

## High-level flow

```text
Local File / Google Drive ──► format detection
        │
        ├─ Parquet ─► RandomAccessFile ─► CachingRandomAccessFile
        │                                      │
        │                                      ▼
        │                            Parquet worker bridge
        │                                      │
        │                                      ▼
        │                            Hyparquet + compressors
        │
        ├─ Drive CSV/TSV/JSON/NDJSON ─► streaming text preview
        │                                 (sequential byte ranges + on-demand SQL snapshot)
        │
        ├─ Local CSV/TSV/JSON/NDJSON/XLSX/DuckDB ─► DuckDB-Wasm tabular backend
        │                                           (local file handle or full snapshot)
        │
        └─ SQLite ─► local/Drive full snapshot cap ─► sql.js Web Worker
                                                       │
                                                       ▼
                                                    React UI
```

OAuth tokens never leave the auth module's memory and are never sent to the
parquet worker or DuckDB. The parquet worker asks the main thread for byte ranges
through a typed message bridge. SQL runs in DuckDB's own Web Worker via
`AsyncDuckDB`.

## Directory map

```
src/
  auth/        Google Identity Services, memory-only token, Open-with state validation
  storage/     RandomAccessFile adapters, block LRU, coalescing range loader, retry/errors
  engines/
    parquet/   Footer parsing, safety caps, metadata summary, preview formatting
    duckdb/    DuckDB-Wasm lifecycle, tabular loading, read-only SQL, formatting
    sqlite/    sql.js worker protocol, read-only SQL validation, result conversion
    tabular/   Backend interface, DuckDB/SQLite backends, Excel worksheet parsing
  workers/     Parquet worker, sqlite.worker.ts and main-thread bridges
  formats.ts   Supported format definitions, extension and magic detection
  dataset/     Unified session types, Parquet session, tabular session snapshot logic
  diagnostics/ Observable measured metrics
  components/  Viewer, tabs, data grid, schema, SQL, diagnostics, legal chrome
  pages/       Landing, Google Drive Open-with flow, legal pages
  hooks/       Dataset lifecycle, auth snapshot, theme, diagnostics subscription
  utils/       Formatting, errors, abort/retry helpers, clipboard/downloads
```

## Storage layer

Every source implements:

```ts
interface RandomAccessFile {
  readonly name: string
  readonly size: number
  read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array>
  close(): Promise<void>
}
```

Adapters:

- `LocalFile`: `Blob.slice().arrayBuffer()`; no upload, no persistent copy.
- `HttpRangeFile`: fetch with `Range`, strict 206 handling, Content-Range and
  length validation when readable, ETag consistency, retries/backoff/timeout and
  cancellation.
- `GoogleDriveFile`: adds a bearer token obtained per attempt from memory and the
  optional `X-Goog-Drive-Resource-Keys` header. It only issues GET requests.

`CachingRandomAccessFile` adds a block-aligned LRU (64 KiB blocks, 64 MiB default),
read-ahead only for reads ≥4 KiB, request deduplication, adjacent block
coalescing into one HTTP range request, capped concurrency and pinned blocks for
the duration of a read. Tiny metadata reads do not trigger a large read-ahead;
this prevents a small file's footer/header read from becoming a whole-file fetch.

The loader batches pending blocks for a short window, merges consecutive blocks,
and aborts a request when no reader still needs it. A malformed or unexpected
response is rejected rather than cached.

Diagnostics are injected into the storage layer and record only observed values.
No estimated "savings" are calculated.

## Parquet metadata and preview

`readParquetFooterInfo` verifies the header/footer magic and reads the 32-bit
footer length before handing bytes to hyparquet. The footer length is capped at
64 MiB. Hyparquet starts with a 64 KiB tail fetch and requests more if needed.

`readDatasetMetadata` validates structural limits and produces a serializable
summary: schema tree, columns, codecs, encodings, row groups, statistics, creator,
key-value metadata and warnings. Statistics are writer-reported values; they are
not computed by scanning data.

`readPreviewRows`:

- Validates the requested row range, columns, row count and selected-column
  uncompressed sizes before decompression.
- Uses hyparquet's async buffer, offset indexes where present, and the
  compressors package.
- Only reads the selected row groups/columns (or the necessary column chunk when
  no offset index is available).
- Converts values into bounded display cells. INT64 is kept as a decimal string.
  Binary is rendered as hex. Nested data is bounded and rendered as text. No
  cell is ever interpreted as HTML.
- Has a per-operation byte budget and a decompression-size guard.

The worker has no credentials. Cancellation increments an operation generation,
rejects pending bridges and aborts the main-thread range requests.

## Non-Parquet tabular formats

Format detection uses the file extension and a small magic-byte check for local
files (`src/formats.ts`); Drive files are detected from name/MIME. `.xls`/`.xlsb`
are rejected explicitly. `.db` is sniffed as SQLite or DuckDB locally.

- **CSV/TSV/JSON/NDJSON/XLSX/DuckDB:** a `TabularSession` owns a `DuckDbEngine`.
  CSV/TSV/JSON use DuckDB's built-in readers and vendored JSON extension; XLSX
  uses the pinned signed `excel` extension and worksheet names read from the
  workbook ZIP (only `workbook.xml` is decompressed with fflate). DuckDB database
  files are attached `READ_ONLY` under alias `source_db` and user tables/views are
  listed from `duckdb_tables()`/`duckdb_views()`. A `dataset` view points at the
  active table/sheet. Overview, Schema and Data previews are generated via
  bounded DuckDB queries (`DESCRIBE`, `COUNT(*)`, `SELECT ... LIMIT/OFFSET`).
- **SQLite:** a `TabularSession` owns a `SqliteEngine` backed by sql.js in
  `src/workers/sqlite.worker.ts`. The database bytes are loaded into a worker
  (`PRAGMA query_only = ON`, `PRAGMA trusted_schema = OFF`); a temporary `dataset`
  view is recreated for the active table. The SQL editor runs read-only
  `SELECT/WITH/VALUES/EXPLAIN` and non-assigning `PRAGMA` statements through the
  same worker. Cancelling a running query terminates the worker; the retained
  snapshot recreates it and restores the active `dataset` view on the next
  request.
- **Drive text streaming preview:** `src/dataset/streamingTextSession.ts` handles
  Drive CSV, TSV, JSON and NDJSON without an upfront full download. It reads
  sequential byte-range chunks (512 KiB) through `GoogleDriveFile` on the main
  thread, decodes with `TextDecoder` using the detected encoding, and parses
  incrementally with a CSV/TSV state machine or an incremental JSON value scanner
  (`src/engines/tabular/streamingText.ts`). The preview retains at most 5,000 rows
  and stops at configured byte budgets (8 MiB initial, 64 MiB total). Row count is
  reported as partial until EOF; Data paging fetches more chunks on demand. The
  SQL tab still requires an explicit full snapshot, loaded by its own DuckDB-Wasm
  engine via `loadTabularSnapshot` with the detected encoding.
- **Size and memory limits:** local SQLite files are limited to the configured
  `sqliteSnapshotBytes` (default 128 MiB); local Excel worksheet metadata scanning
  is limited to 128 MiB. Excel, SQLite and DuckDB Drive files are downloaded in
  full only after an explicit consent screen, under `driveTabularSnapshotBytes`
  (default 128 MiB, shared with the Drive SQL snapshot setting). Drive SQL
  snapshots for any format use the same explicit consent and cap. Exceeding a cap
  produces a controlled error and no silent fallback.
- **Results and exports:** DuckDB-backed formats share the read-only SQL
  validation and export path. SQLite uses a separate read-only statement analyzer
  and strict row/column/text-byte limits; exports are produced locally (CSV/JSON
  serialization and Parquet via hyparquet-writer).

## Google Drive Open-with flow

1. `/open?state=…` is parsed strictly: URL-decoded JSON, size limit, allowed
   action (`open`), 1–20 valid file IDs, optional valid resource keys, userId.
2. GIS is loaded only after the user chooses to connect. The token client requests
   `drive.file` and `drive.install` (`drive.install` only registers the app in
   Drive's “Open with” menu and grants no file access).
3. `files.get` checks metadata, supported extension/MIME, trashed state, download
   capability and size before any media request.
4. For Parquet, media ranges are fetched directly from Google with the token in an
   Authorization header and the resource key header when supplied.
5. For CSV/TSV/JSON/NDJSON, the app opens a streaming text preview immediately:
   sequential byte-range chunks are fetched as needed (bounded by preview budgets),
   with no full-download consent. The SQL tab separately requests an explicit full
   snapshot under the cap.
6. For Excel/SQLite/DuckDB, the metadata response leads to an explicit consent
   screen. After confirmation, the full file is downloaded in bounded chunks
   (subject to the configured cap) into tab memory and processed locally; OAuth
   tokens are never passed to the SQLite or DuckDB workers.
7. A 401 marks the auth state expired. The open session, parsed metadata and the
   selected tab remain; the user reconnects and retries the failed operation. A
   new token is read dynamically by the storage adapter.

Multiple file IDs are modelled by `/open`, with file tabs. Each active file gets
its own session and diagnostics. Switching files closes the previous session.

## SQL

DuckDB-Wasm is pinned to 1.32.0 (DuckDB 1.4.3). It runs in its worker; the main
thread only orchestrates.

- **Local Parquet SQL** registers a browser `File` handle
  (`DuckDBDataProtocol.BROWSER_FILEREADER`). DuckDB reads the local file itself;
  those reads are outside ParquetCat's range cache and are disclosed as such.
  Local CSV/TSV/JSON/NDJSON/XLSX use the same file-handle path.
- **Drive SQL** downloads the complete Parquet file only after explicit consent,
  under a default 128 MiB cap, and registers the bytes as a virtual file. This is
  a documented limitation, not a silent fallback.
- **DuckDB database files** are attached with `READ_ONLY`; **SQLite databases**
  run through sql.js with `query_only` enabled, not through the DuckDB SQLite
  extension (whose file VFS does not work with DuckDB-Wasm's virtual files).
- The app fetches the pinned signed Parquet/JSON/Excel extension binaries from its
  own `/extension-repository/v1.4.3/wasm_eh/` path. Autoinstall/autoload and the
  HTTP filesystem are disabled. External URL literals are rejected.
- SQL statements are restricted to SELECT/WITH/FROM/SUMMARIZE (wrapped in a
  subquery with a bounding LIMIT) and DESCRIBE/SHOW/EXPLAIN (metadata only;
  EXPLAIN ANALYZE is rejected). Multiple statements are rejected.
- Results are bounded by rows, columns and approximate text bytes. Query
  cancellation calls DuckDB's cancel API. Exports are re-run through DuckDB and
  written to the virtual FS before download; the file is dropped afterward.
- `arrowLosslessConversion` is disabled because the alternate bridge in the
  pinned build returns booleans as raw bytes and timestamps as Date64 numbers.
  The standard bridge keeps BigInt, Decimal objects, Bool and List/Struct values;
  formatting handles each explicitly. INT64 stays exact. DuckDB timestamps arrive
  as Date64 milliseconds, which is displayed with microsecond fraction where the
  bridge carries it.

## Static asset split

Cloudflare limits each static asset file to 25 MiB; the DuckDB EH Wasm module is ~34 MiB.
At build time a Vite plugin:

1. reads the pinned module,
2. emits 16 MiB parts under `dist/duckdb/`,
3. emits a manifest with version, total size and per-part sizes,
4. verifies the vendored Parquet/JSON/Excel extension SHA-256 values.

At runtime `src/engines/duckdb/assets.ts` fetches the manifest and same-origin
parts, validates sizes and assembles a Blob URL for DuckDB instantiation. The
Blob URL is revoked after initialization. This is entirely static and works for
self-hosters.

## UI and state

- The custom router uses the History API; `wrangler.jsonc` sets Cloudflare Workers Static Assets `not_found_handling: "single-page-application"` for SPA fallback. Do not add a Workers `_redirects` SPA rule.
- Dataset sessions are created on file selection/open and closed on unmount,
  close, or file switch.
- Tabs are mounted after first visit so preview/SQL state survives tab changes.
- Diagnostics uses `useSyncExternalStore`; metrics are throttled for rendering.
- CSS is hand-written with light/dark custom properties. Fonts are system fonts.
  No external font or icon CDN is used.
- Cell rendering is text-only and bounded. Native `<dialog>` is used for value
  inspection.
- Analytics is not implemented in app code. Cloudflare Zaraz's consent interface
  and Google Analytics 4 tool are configured in the Cloudflare dashboard. No
  dataset values, Drive IDs, file names, SQL or tokens are sent to analytics.

## Failure model

Errors have stable codes (`auth-required`, `permission-denied`, `not-found`,
`range-not-satisfiable`, `unexpected-full-response`, `invalid-range-response`,
`file-changed`, `rate-limited`, `network`, `timeout`, `server`,
`invalid-parquet`, `resource-limit`, `unsupported`, `aborted`, `closed`). The UI
shows a controlled message and never raw credentials. Retries are limited to
idempotent range reads. The auth error path preserves the open file.
