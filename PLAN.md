# ParquetCat implementation plan

Status: release candidate (live Google Drive verification pending)
Started: 2026-12-08
Last updated: 2026-12-15
Owner: FRANDUSTRY LIMITED

This document records the implementation plan, architectural decisions, verified
upstream behaviour, risks and milestone status. It is updated as work lands.
`docs/feasibility.md` contains the detailed Phase 0 findings.

## Product constraints

ParquetCat is a static, client-side application. There is no application backend,
no server-side computation, no advertising and no application-level telemetry.
User dataset bytes are read directly by the browser from the local disk or
Google Drive, and are never uploaded to FRANDUSTRY LIMITED. Access tokens live
in JavaScript memory only.

**Product update (2026-12-15):** the owner enabled consent-gated Google
Analytics 4 through Cloudflare Zaraz at the Cloudflare edge. Zaraz Consent
Management blocks GA before opt-in, URL query parameters are removed before
events are forwarded, and privacy/legal pages disclose the setup. No dataset
contents, file names, Drive IDs, SQL, results or tokens are sent to analytics.

The app must still work if deployed anywhere that can serve static files. The
reference deployment is Cloudflare Workers Static Assets, using
`wrangler.jsonc`, `public/_headers` and SPA fallback via Workers
`not_found_handling`.

## Milestones

| # | Milestone | State | Exit criteria |
|---|---|---|---|
| 0 | Feasibility | Complete | Upstream protocols verified; local mocks tested; live Drive/GIS verification remains a documented manual step |
| 1 | Storage core | Complete | Adapters, LRU, coalescing, retries, cancellation, metrics and tests passing |
| 2 | Parquet engine | Complete | Worker metadata/preview, safety limits, exact INT64, nested/timestamp/binary handling and fixtures |
| 3 | Google Drive | Implemented, mock-tested | Strict state parsing, memory-only GIS, Drive adapter, resource keys, reauth flow; live account pending |
| 4 | Viewer UI | Complete | Overview, virtualized data, schema, diagnostics, light/dark, keyboard/reduced-motion |
| 5 | SQL | Complete | Local files direct; Drive explicit capped snapshot; bounded read-only queries, export, cancellation |
| 6 | Hardening | Complete for first release | CSP, caps, malformed-input tests, WCAG A/AA checks, privacy/legal pages |
| 7 | Release readiness | Mostly complete | Tests/CI/docs ready; public deployment and live Drive verification intentionally not performed |
| 8 | Multi-format tabular viewer | Complete locally (2026-12-17) | CSV/TSV/JSON/NDJSON/XLSX via DuckDB-Wasm; SQLite via sql.js; DuckDB read-only attach; tests/fixtures; Drive snapshot consent + cap |

A milestone is only complete when its tests pass and its limitations are
documented.

## Architecture decisions

### AD-001 — Static SPA, history routing, host fallback

Use a small hand-written history router rather than a routing dependency.
Cloudflare Workers Static Assets serves `index.html` for unknown paths through
`not_found_handling: "single-page-application"` in `wrangler.jsonc`.
Pages: `/`, `/open`, `/privacy`, `/terms`, `/support`, `/about`, `/licenses`.

### AD-002 — Storage stays framework-free

`src/storage/` knows nothing about React, Parquet or DuckDB. All adapters
implement a POSIX-`pread`-style `RandomAccessFile`. Diagnostics are an injected
observer, so tests can run with no UI.

### AD-003 — Parquet parsing in a dedicated worker

Hyparquet runs inside `src/workers/parquet.worker.ts`. The worker cannot hold
Drive credentials; it asks the main thread for byte ranges through a typed
message bridge. The main thread serves those ranges from the caching adapter.
This keeps decompression and transposition off the UI thread, and keeps tokens
out of the parsing worker.

Only one metadata/preview operation runs at a time. Cancellation bumps an
operation generation, rejects pending slices, and aborts the matching HTTP
requests on the main thread.

### AD-004 — Block LRU cache with a coalescing range loader

The cache stores 64 KiB blocks up to a configurable limit. Reads expand through
read-ahead for reads of 4 KiB or more, and a short batching window merges
adjacent missing blocks into one HTTP request. In-flight work is deduplicated
and cancelled when all of its waiters abort. Blocks needed by an active read are
pinned, bounding temporary cache overage. Requests are limited by a semaphore.
HTTP retries use exponential backoff with jitter. A 64 KiB initial footer fetch
avoids turning a small file's metadata read into a full-file read.

The diagnostics object reports only observed values: HTTP attempts, bytes
received, cache hits/misses, bytes served from cache, retries, cancellations and
query durations. No estimated savings are shown.

### AD-005 — Google Drive access

- Scopes: `https://www.googleapis.com/auth/drive.file` and
  `https://www.googleapis.com/auth/drive.install` (updated 2026-12-15:
  `drive.install` is required to register in Drive's “Open with” menu; it is
  non-sensitive and grants no file access).
- ParquetCat never creates or modifies files.
- GIS token model; token in a module-scoped value, never in React state,
  storage, URLs or logs.
- File metadata via `files.get` with an explicit field list.
- Media via `files.get?alt=media` with `Range` and, when supplied,
  `X-Goog-Drive-Resource-Keys`.
- Partial requests must return `206`; a `200` carrying a whole file is rejected,
  never silently cached. `Content-Range` is validated when the browser exposes
  it; response length is always validated.
- Read-only by construction: ParquetCat only issues GET requests.

### AD-006 — DuckDB-Wasm SQL scope

DuckDB-Wasm 1.32.0 is used for SQL. Direct authenticated Drive range reads inside
DuckDB are not used:

1. The reliable, documented path for custom authenticated random access is not
   exposed to DuckDB-Wasm through a public file-system registration API.
2. Passing a bearer token into DuckDB secrets expands credential exposure into
   the SQL session. A user query must not be able to reach OAuth credentials.
3. DuckDB's httpfs/open behavior differs between native and Wasm builds.

Therefore:

- **Local files** are registered with DuckDB's browser file-reader protocol, so
  SQL reads the selected local file without copying it into ParquetCat's cache.
- **Drive files** can be queried only after the user explicitly loads a
  **bounded snapshot** into browser memory, after being shown the byte size and
  memory implication. A hard cap (default 128 MiB) applies. Above the cap SQL is
  unavailable, and the UI explains why. There is no silent whole-file download.
- The metadata, schema, preview and diagnostics features work independently of
  SQL for files of any size.

This is a disclosed alternative, not hidden full-file download. See
`docs/feasibility.md`.

### AD-007 — Query safety

- Only read-only queries are accepted: `SELECT`, `WITH`, `FROM`, `SUMMARIZE`,
  `DESCRIBE`, `SHOW`, `EXPLAIN` (not `EXPLAIN ANALYZE`). External URL literals
  are rejected, in addition to the CSP and disabled DuckDB HTTP filesystem/fetch
  controls.
- `SELECT`/`WITH`/`FROM`/`SUMMARIZE` are wrapped in `SELECT * FROM (<query>) …
  LIMIT N+1`, which both bounds materialisation and prevents data-modifying
  statements from parsing.
- Multiple statements are rejected with a small quote/comment-aware scanner.
- DuckDB extension auto-install/auto-load is disabled and its HTTP filesystem is
  disabled. Literal external URLs in SQL are rejected; the CSP additionally
  blocks unlisted network origins. Dynamically constructed URLs remain a
  residual risk bounded by the CSP and query cancellation.
- Result rows are materialised with a bound; cancellation calls the DuckDB
  connection's cancellation API.
- Exports (`COPY … TO` + virtual FS read-back) are bounded by the same limit.

### AD-008 — Untrusted Parquet safety limits

- Verify footer magic, minimum file size and declared footer length before
  handing bytes to hyparquet; cap metadata length (default 64 MiB).
- Cap structural counts (row groups, columns, schema depth, row count) and
  selected-column uncompressed bytes before preview.
- Bound bytes read for metadata and preview with a byte budget wrapped around
  the AsyncBuffer.
- Render every cell as text. No `dangerouslySetInnerHTML`, no cell-provided
  markup, no cell-provided links.
- Bound nested JSON rendering and binary previews.
- Do not claim protection against all decompression bombs; document residual
  risk in `docs/security.md`.

### AD-009 — No third-party runtime CDN

React, Arrow, DuckDB-Wasm, hyparquet and all fonts/styles are bundled or
self-hosted. The only third-party runtime script loaded by the app is Google
Identity Services (`accounts.google.com/gsi/`), which Google does not support
self-hosting. Consent-gated analytics uses Cloudflare Zaraz's same-origin loader
configured at the edge; Google Analytics 4 is called by Zaraz, not loaded as a
Google script by the app.

### AD-010 — Cloudflare 25 MiB static asset limit

Cloudflare limits each static asset to 25 MiB. The DuckDB EH Wasm module is
about 34 MiB. A build plugin splits it into three versioned same-origin parts
(16 MiB, 16 MiB, ~0.7 MiB) with a JSON manifest; the browser validates sizes and
assembles the parts into a Blob URL only when SQL is opened. The URL is revoked
after instantiation. No full Wasm asset is shipped and no CDN is used.

### AD-011 — Self-hosted signed DuckDB extensions

DuckDB's Parquet, JSON and Excel extensions are not bundled in the Wasm module. The
official signed `wasm_eh` extensions for the pinned DuckDB 1.4.3 runtime are
vendored under `public/extension-repository/v1.4.3/wasm_eh/` and loaded through
`custom_extension_repository` pointing at the app's own origin. SHA-256 hashes are
pinned and checked at build time; DuckDB signature verification remains enabled.
Autoinstall/autoload and the HTTP filesystem are disabled, and SQL with external
URL literals is rejected. This avoids an extension CDN and keeps deployment
static.

### AD-012 — DuckDB Arrow bridge configuration

`arrowLosslessConversion` is disabled: in the pinned build it returns booleans as
raw Int8 bitmap bytes and timestamps as Date64 milliseconds. The standard bridge
preserves INT64 as BigInt, Decimal values as exact decimal objects, booleans as
Bool, and List/Struct values with real structure. Custom formatting handles
DuckDB timestamps (Date64 ms), dates, times, decimals, huge integers and nested
values. INT64 is never converted through Number.

### AD-013 — Toolchain versions

Pinned dependencies and committed `package-lock.json`. TypeScript 6.0 is used
because the current stable TypeScript 7 is outside `typescript-eslint`'s
supported range (`<6.1.0`); this is revisited when the linter supports it.
DuckDB-Wasm is pinned to stable 1.32.0 rather than a `-dev` release.
Dependencies are exact and the lockfile is committed.

## External verification status

Verified from upstream documentation and/or live unauthenticated probes:

- Drive UI "Open with" passes a URL-encoded `state` containing `ids`,
  `action`, `userId` and optional `resourceKeys`.
- GIS browser token model, supported CSP/COOP origins, and no refresh-token
  storage on the app side.
- Drive `files.get?alt=media` supports `Range` partial downloads.
- Live CORS preflight to the Drive media endpoint from
  `https://parquetcat.frandustry.com` returned 200 and allowed
  `authorization,range,x-goog-drive-resource-keys`; the unauthenticated GET
  response carried CORS headers.
- Local browser tests (Chromium 159) verify footer reads, preview, SQL, exports,
  cancellation, mocked GIS/Drive ranges, resource keys, reauthorization and
  production CSP.
- The pinned signed Parquet/JSON/Excel extensions load from the app's own static
  repository; the ~34 MiB DuckDB Wasm is split below Cloudflare's 25 MiB limit.
- hyparquet supports async random access, footer-only metadata reads, row/column
  selection, optional offset indexes and INT64 `BigInt` values.
- DuckDB-Wasm 1.32.0 exists as a stable release and can register local file
  handles and buffers from JavaScript.

Not yet verified live (requires user credentials and a deployed OAuth client):

- Authenticated Drive range response headers, including whether
  `Content-Range` is exposed by CORS for successful 206 responses.
- The full GIS consent flow and Drive UI launch.
- Multi-browser behaviour, OPFS/threading, and large-file performance.

The UI and documentation must not claim these are verified.

## Technical risks

| Risk | Impact | Mitigation |
|---|---|---|
| Drive does not expose `Content-Range` to JS | Can't strictly validate start/end | Require 206, validate exact byte length, treat missing `Content-Range` as a documented limitation, fail on inconsistent totals when present |
| Large footer exceeds metadata cap | File can't be opened | 64 MiB cap with a clear error; no unbounded allocation |
| Worker termination or hung read | Stuck preview | Operation generation, AbortController timeouts, error state with retry |
| Memory pressure from SQL snapshot | Tab crash | Size disclosure, hard cap, explicit consent, spilling enabled, easy discard |
| GIS popup closed by user | Promise never settles | Timeout and retry UI; callback may not fire |
| Access token expires mid-session | Failed range request | 401 marks auth expired, preserves file state, user reconnects and retries |
| Drive file changes during reads | Mixed-version preview | Record Drive version/md5/ETag; reject mismatched ETag/total; prompt reload |
| Malicious Parquet metadata/codec | Memory exhaustion | Footer and structural caps, read budgets, selected-chunk uncompressed-size checks, documented residual risk |
| CSP vs Wasm/GIS | App broken in production | Production-preview E2E test, console/CSP checks, documented origins |
| DuckDB bundle size (~34 MiB wasm) | Slow first SQL load; Cloudflare 25 MiB limit | Lazy-load only when SQL is opened; split into <25 MiB same-origin parts with a manifest; pinned extensions |

## Testing strategy

- **Unit**: cache/range merging/cancellation/backoff decisions, URL/state
  validation, auth token lifetime, query wrapping/read-only validation, value
  formatting, metadata summaries, large footers.
- **Integration**: real HTTP server fixture exercising 206, unexpected 200,
  bad `Content-Range`, short bodies, 401/403/404/416/429/5xx, timeouts,
  gzip/brute tests; hyparquet fixtures including nested types, decimals,
  timestamps, large INT64 and truncated files.
- **E2E**: Playwright against the production build: local file open, metadata,
  preview, schema, diagnostics, SQL query, truncation, CSV/JSON/Parquet export,
  malformed `/open` state, CSP console check, keyboard/mobile smoke.
- **Not automated**: live Google OAuth, Drive UI launch and live Drive range
  headers. Documented manual verification steps are in
  `docs/google-drive-setup.md`. The mocked Playwright suite verifies the browser
  integration, headers, resource keys and reauthorization path without claiming
  live verification.


### AD-009 — Multi-format tabular support (2026-12-17)

- Keep Parquet on its footer-first hyparquet range engine.
- Add `formats.ts` extension/magic detection plus a `TabularSession` abstraction.
- Use DuckDB-Wasm for CSV, TSV, JSON, NDJSON, Excel `.xlsx` (vendored signed
  `excel` extension; worksheet names via fflate) and DuckDB database files
  (`ATTACH ... (READ_ONLY)`). `dataset` is a replaceable view over the active
  table/sheet; previews and schema use bounded DuckDB queries.
- Use sql.js in a dedicated Web Worker for SQLite: `PRAGMA query_only = ON`,
  `trusted_schema = OFF`, a read-only SQL analyzer, `dataset` temp view, bounded
  results, local CSV/JSON/Parquet export and worker re-creation on cancellation.
  The DuckDB sqlite_scanner extension cannot open virtual files in the pinned
  Wasm runtime.
- Local SQLite files, local XLSX workbook metadata scanning and non-Parquet Drive
  snapshots are capped (default 128 MiB). Non-Parquet Drive files require an
  explicit full-download consent screen; Parquet keeps range requests.
- Privacy/legal/security/README/deployment docs and UI copy must stay updated
  when supported formats or caps change.
- Drive UI Integration MIME types/extensions must be updated in Google Cloud by
  the owner after local verification; do not add `application/octet-stream`.

## Non-goals for the first release

- Writing or modifying Drive files.
- Browsing arbitrary Drive files (Google Picker) or Google Workspace exports.
- Drive shortcuts and shared-drive admin workflows not exercised by tests.
- Persisting dataset contents, query results or tokens offline.
- Multi-file joins in one SQL snapshot (multiple file IDs are modelled at the
  Drive-session level; the first release queries one active file).
- Claims of compliance certification or external audit.

## Verification log

Run on 2026-12-08 in the development environment (macOS, Node 24.18.0):

| Command | Result |
|---|---|
| `npm ci` | Installed from the committed lockfile |
| `npm run typecheck` | Passed (app, tests, Node configs) |
| `npm run lint` | Passed |
| `npm test` | 73 tests passed across 8 files |
| `npm run build` | Passed; all static assets under Cloudflare's 25 MiB per-file limit |
| `npm run e2e` | 11 Playwright tests passed against the production build (Chromium 159) |
| `npm audit --omit=dev` | 0 production dependency vulnerabilities reported at that time |
| `find dist -type f -size +25M` | No output |

E2E coverage includes local open/metadata/preview/schema/diagnostics, malformed
files, SQL query/CSV export/cancel/external-URL rejection, WCAG A/AA scans,
theme, keyboard tabs and mobile layout, mocked Google Drive range headers including resource
keys and token non-persistence, multiple Drive file IDs, explicit SQL snapshot,
401 reauthorization with state preservation, and malformed Drive state.

The mocked Drive tests do **not** prove live Google OAuth, Drive UI launch,
successful authenticated 206 responses, CORS-exposed `Content-Range`, resource
keys against a real link-shared file, Cloudflare Workers deployment, or large-file
performance. Those remain manual verification items in
`docs/google-drive-setup.md`, `docs/deployment.md` and `docs/feasibility.md`.


### Multi-format verification log (2026-12-18)

Run in the development environment on branch `feat/multi-format` before production deployment:

| Command | Result |
|---|---|
| `npm run typecheck` | Passed |
| `npm run lint` | Passed |
| `npm test` | 97 tests passed across 13 files |
| `npm run build` | Passed; DuckDB, sql.js Wasm and extensions under 25 MiB per asset |
| `npm run e2e` | 26 Playwright tests passed against the production build |

E2E covers local CSV/TSV/JSON/NDJSON/Excel/SQLite/DuckDB open, preview, schema,
table/worksheet switching, SQL query/export/cancel, read-only rejection, SQLite
worker restart after cancellation, CSV encoding edge cases (UTF-8 BOM, UTF-16LE,
Latin-1, rejected encodings, invalid/empty files, special characters, a larger
CSV), WCAG checks, legal/support link and mailto checks, and mocked Drive
streaming CSV/JSON previews (bounded range chunks, on-demand paging, SQL snapshot
only after confirmation, token non-persistence) plus Excel full-download consent.
Live Drive streaming previews/snapshot downloads and real `.xlsx`/DuckDB files
beyond synthetic fixtures still require manual verification by the owner.


### Production deployment log (2026-12-18)

- Merged `feat/multi-format` into `main` and pushed commit `3711f40` to
  `origin/main`; Cloudflare Workers Builds deployed the new production bundle
  (`assets/index-BDP5GVQE.js`).
- Verified live `/`, `/privacy`, `/terms`, `/support` return HTTP 200; the live
  Support page displays `mailto:admin@frandustry.com`; live local CSV, JSON and
  Parquet files opened with previews, and CSV SQL returned the expected row
  count. Production CSP/security headers and the Excel DuckDB extension endpoint
  were checked.
- Google Cloud Console Drive UI Integration/Marketplace listing changes were not
  made from the development environment; the owner must apply the checklist in
  `docs/marketplace-review-response.md` and verify real Drive Open with flows.
- Support email inbox delivery could not be verified programmatically; MX records
  for `frandustry.com` resolve to Google Workspace. Owner confirmation is required.


### Drive streaming preview log (2026-12-18)

- Drive CSV, TSV, JSON and NDJSON previews now stream sequential byte-range
  chunks (512 KiB chunks, 8 MiB initial budget, 64 MiB preview budget, 5,000-row
  preview cap); paging fetches more chunks on demand.
- The SQL tab still requires explicit full-snapshot consent and loads the
  snapshot into DuckDB-Wasm with the detected format/encoding. Excel, SQLite and
  DuckDB Drive files still require full-download consent on open.
- Verified locally: 97 unit/integration tests, 26 Playwright tests, typecheck,
  lint and production build. Mocked Drive tests verify CSV/JSON streaming
  previews, bounded range requests, paging, SQL snapshot-on-demand and Excel
  full-download consent.
