# ParquetCat

**Query your data where it lives.**

ParquetCat is a local-first Apache Parquet-first viewer and SQL workspace for
files on your device or Google Drive. Parquet files use footer metadata and
byte-range previews. CSV, TSV, JSON, NDJSON, Excel `.xlsx`, SQLite and DuckDB
files are also processed locally in the browser; SQL queries run through
DuckDB-Wasm or sql.js. There
is no application backend. With visitor consent, aggregate page analytics is
provided through Cloudflare Zaraz and Google Analytics 4; dataset bytes, file
names, Drive IDs, SQL and tokens are never sent to analytics.

- Website: https://parquetcat.frandustry.com
- Publisher: FRANDUSTRY LIMITED (England and Wales, company 16337907)
- Licence: AGPL-3.0
- Source: https://github.com/frandustry/parquetcat

> Your data belongs to you, not us.

## Features

- Open local Parquet, CSV, TSV, JSON, NDJSON, Excel `.xlsx`, SQLite, SQLite3 and
  DuckDB files by drag-and-drop or file picker.
- Open a Drive file through the official Drive UI **Open with** entry point.
- Parquet footer metadata: size, rows, schema, row groups, codecs, encodings,
  statistics, creator, format version.
- Tabular format metadata and schema with inferred or declared column types,
  table/worksheet switching for Excel, SQLite and DuckDB databases.
- Bounded, virtualized previews with column selection and pagination.
- Nested structs/lists, nullable values, timestamps, binary values and exact
  INT64 rendering (no `Number` conversion).
- SQL through DuckDB-Wasm in a worker for Parquet, CSV, TSV, JSON, NDJSON,
  Excel and DuckDB, and read-only SQL through sql.js in a worker for SQLite,
  with bounded results, cancellation and CSV/JSON/Parquet export.
- SQLite is opened read-only with `PRAGMA query_only`; DuckDB databases are
  attached `READ_ONLY`; CSV/JSON/Excel types and column limits are disclosed.
- Bounded block LRU cache, request deduplication, adjacent-range coalescing,
  read-ahead, retries with jitter and cancellation.
- Diagnostics built from observed values: range requests, bytes received, cache
  hit rate, bytes served from cache, retries, query timing and a request log.
- Light/dark themes, keyboard navigation, reduced-motion support and WCAG A/AA
  automated checks.

## Important limits

These are deliberate and documented in the UI:

- **Drive previews use ranges; full snapshots are explicit.** Parquet metadata and
  previews use byte-range requests. CSV, TSV, JSON and NDJSON Drive previews stream
  sequential byte-range chunks on demand (512 KiB chunks, initial preview up to
  8 MiB, 5,000-row preview cap); page navigation fetches more chunks as needed.
  Excel, SQLite and DuckDB Drive files require an explicit full download under a
  128 MiB default cap (`VITE_DRIVE_SQL_SNAPSHOT_MIB`). Drive SQL requires an
  explicit capped full snapshot for every format. No silent full-file download
  occurs.
- **Local non-Parquet limits.** SQLite databases and the Excel worksheet metadata
  scan are limited to 128 MiB (`VITE_SQLITE_SNAPSHOT_MIB` for SQLite). Legacy
  `.xls`/`.xlsb` is unsupported. SQLite integers are JavaScript numbers (precision
  beyond ±2^53 may be lost); DuckDB database files must be compatible with
  DuckDB 1.4.3 storage. CSV/JSON/Excel column types are inferred and documented in
  the UI. CSV/TSV supports UTF-8 (with or without BOM), UTF-16LE with BOM and
  Latin-1; JSON/NDJSON must be UTF-8; unsupported encodings are rejected with a
  controlled error.
- **Encrypted Parquet files are rejected.**
- **Google Drive shortcuts are not followed.** Open the target file.
- **Google Workspace exports and Google Picker browsing are not implemented.**
- **DECIMAL preview values** may be rounded by hyparquet's Number conversion
  for precision >15 digits; INT64 remains exact. SQL decimals are exact.
- **Preview timestamps** use JavaScript Dates (millisecond precision); SQL
  timestamps show microseconds. Both are labelled where relevant.
- **Live Google Drive/GIS flows** need a configured OAuth client and manual
  verification. The repository tests use mocked Drive APIs and synthetic fixtures
  for Parquet and every additional supported format.

See [docs/security.md](docs/security.md), [docs/feasibility.md](docs/feasibility.md)
and [docs/extension-provenance.md](docs/extension-provenance.md) for the full model.

## Quick start

Requirements: Node.js 22.12+ (Node 24 recommended), npm 10+.

```bash
npm ci
cp .env.example .env.local   # optional for local files; set the Google client ID for Drive
npm run dev
```

Local file viewing works without any environment variables. Google Drive
requires a public OAuth Web client ID and Drive UI integration; see
[docs/google-drive-setup.md](docs/google-drive-setup.md).

Useful commands:

```bash
npm run typecheck   # app, tests and Node configs
npm run lint
npm run test        # Vitest unit and integration tests
npm run build       # typecheck + production build
npm run preview     # serve dist at http://127.0.0.1:4173
npm run e2e         # Playwright (production build with a test OAuth client ID)
npm run e2e:install # one-time Chromium download
npm run fixtures    # regenerate synthetic Parquet fixtures (requires DuckDB CLI)
npm run licenses    # regenerate THIRD_PARTY_NOTICES.md
```

## Architecture at a glance

- `src/storage/` is React-free: local, HTTP-range and Google Drive adapters
  implement a `pread`-style `RandomAccessFile`, wrapped by a bounded block cache
  and coalescing loader.
- `src/workers/parquet.worker.ts` parses the footer and selected row groups in a
  worker. Tokens never enter the worker; it requests byte ranges over a typed
  message bridge. `src/workers/sqlite.worker.ts` runs sql.js in a separate worker
  with the full SQLite snapshot; it never receives Google credentials.
- `src/auth/` uses Google Identity Services' token model. The token lives in a
  private module field only; only status is exposed to React.
- `src/engines/duckdb/` loads a pinned DuckDB-Wasm build and pinned, signed
  Parquet/JSON/Excel extensions from the app's own origin. Queries are read-only,
  row/column/byte bounded, and external URL literals are rejected. It also backs
  generic tabular previews for DuckDB-readable formats.
- `src/engines/sqlite/` wraps sql.js (self-hosted Wasm) for read-only SQLite
  browsing, querying and exports. `src/engines/tabular/` contains format-specific
  backends and Excel worksheet-name extraction.
- `src/components/` and `src/pages/` use plain CSS and a small history router.

The production build splits the ~34 MiB DuckDB Wasm module into 16 MiB parts
(with a manifest) because Cloudflare limits individual static assets to 25 MiB.
The browser assembles the same-origin parts into a Blob URL when SQL or a
DuckDB-backed tabular format needs DuckDB. sql.js Wasm and signed DuckDB
extensions are served from the same origin. Nothing is fetched from a
third-party CDN.

See [docs/architecture.md](docs/architecture.md) for details.

## Google Drive setup

Configure an OAuth consent screen, a Web client, Drive UI Integration using the
`/open` URL, and the Marketplace SDK Drive app. Request:

```
https://www.googleapis.com/auth/drive.file
https://www.googleapis.com/auth/drive.install
```

`drive.file` lets ParquetCat read files explicitly opened with it. `drive.install`
is a non-sensitive scope that registers ParquetCat in the user's Google Drive
“Open with” menu; it does not grant access to any additional Drive files. Do not
request `drive.readonly` or `drive`. Full steps, including the Open with
registration flow, are in [docs/google-drive-setup.md](docs/google-drive-setup.md).

## Deployment

Cloudflare Workers Static Assets is the reference host. The repo includes
`wrangler.jsonc` (assets directory `dist`, SPA fallback via
`not_found_handling`). Workers Builds uses build command `npm run build` and
deploy command `npx wrangler deploy`; `npm run deploy` works locally. The
generated `dist/_headers` sets a restrictive CSP, security headers, and cache
policy. Consent-gated Google Analytics 4 is configured separately in Cloudflare
Zaraz (consent management, SPA page views, and query-parameter removal) and is
not part of the app bundle. Do not add a `_redirects` SPA rule for Workers; see
[docs/deployment.md](docs/deployment.md) for details, self-hosting notes and the
Cloudflare asset-size constraint.

Do not deploy publicly or submit to Google Workspace Marketplace without the
project owner's approval.

## Testing and verification

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run e2e
```

- Unit/integration tests cover format detection, storage errors (unexpected 200,
  bad Content-Range, truncated bodies, 401/403/404/416/429/5xx, ETag changes,
  cancellation), cache/coalescing/concurrency, SQL validation (DuckDB and
  SQLite), Drive metadata, auth token lifetime, Excel worksheet names, and
  Parquet metadata/preview (nested, decimal, timestamps, INT64, snappy/gzip/zstd,
  large footer, malformed files).
- Playwright runs against the production build with mocked Google Identity
  Services and Drive APIs. It covers local Parquet and CSV/TSV/JSON/NDJSON/Excel/
  SQLite/DuckDB open, preview, schema, table switching, SQL query/export/cancel,
  Drive range headers, resource keys, explicit snapshot consent (Parquet SQL and
  non-Parquet CSV), reauthorization after 401, malformed state, theme/keyboard,
  mobile layout and WCAG A/AA checks.
- **Not tested live:** real Google OAuth consent, Drive UI launch, live Drive
  range/CORS responses, live Drive streaming previews/snapshot downloads, real
  resource-key access, cross-browser matrix, and large-file performance. Manual
  steps are listed in the setup and deployment docs. Do not claim those are
  verified until they are.

## Privacy and security

There is no application backend. Dataset bytes and OAuth tokens are never sent
to FRANDUSTRY LIMITED. Google API requests go directly from the browser to
Google. Parquet and CSV/TSV/JSON/NDJSON previews use read-only range requests;
Excel/SQLite/DuckDB Drive files and SQL snapshots are downloaded in full only
after explicit consent under a size cap. Tokens are held
only in memory and never written to cookies, localStorage, sessionStorage,
IndexedDB or URLs. Theme preference and SQL text history are stored in
localStorage; Cloudflare Zaraz stores the analytics consent choice in a
first-party cookie. Google Analytics 4 is loaded through Cloudflare Zaraz only
after consent, with URL query parameters removed. Query results and dataset
contents are not saved.

The project has not obtained an external security audit or compliance
certification. See [privacy](src/pages/LegalPages.tsx), [SECURITY.md](SECURITY.md)
and [docs/security.md](docs/security.md).

## Licence and notices

ParquetCat is licensed under the GNU Affero General Public License v3.0 (AGPL-3.0-only). See [LICENSE](LICENSE) and
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Google Identity Services is
loaded from Google's required origin; all other runtime dependencies and
WebAssembly assets are served from the app's own static origin.
