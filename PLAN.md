# ParquetCat implementation plan

Status: active
Started: 2026-12-08
Owner: FRANDUSTRY LIMITED

This document records the implementation plan, architectural decisions, verified
upstream behaviour, risks and milestone status. It is updated as work lands.
`docs/feasibility.md` contains the detailed Phase 0 findings.

## Product constraints

ParquetCat is a static, client-side application. There is no application backend,
no server-side computation, no telemetry, no analytics and no advertising. User
dataset bytes are read directly by the browser from the local disk or Google
Drive, and are never uploaded to FRANDUSTRY LIMITED. Access tokens live in
JavaScript memory only.

The app must still work if deployed anywhere that can serve static files. The
reference deployment is Cloudflare Pages, using `public/_headers` and
`public/_redirects`.

## Milestones

| # | Milestone | State | Exit criteria |
|---|---|---|---|
| 0 | Feasibility | In progress | Upstream protocols verified; adapters and footer read proven under tests; DuckDB limitation documented |
| 1 | Storage core | Planned | Random-access adapters, LRU cache, coalescing, retries, cancellation and honest metrics with unit/integration tests |
| 2 | Parquet engine | Planned | Worker-based metadata and preview, safety limits, exact INT64 handling, nullable/nested/timestamp/binary support |
| 3 | Google Drive | Planned | Strict `/open` state parsing, memory-only GIS tokens, Drive range adapter, resource keys, reauth flow |
| 4 | Viewer UI | Planned | Overview, virtualized data preview, schema tree, diagnostics; light/dark; keyboard and reduced-motion support |
| 5 | SQL | Planned | DuckDB-Wasm worker engine; local files directly, Drive only through an explicitly confirmed bounded snapshot; bounded results; export; cancellation |
| 6 | Hardening | Planned | CSP, security limits, malformed-input tests, accessibility review, privacy/legal pages |
| 7 | Release readiness | Planned | Full test suite, CI, reproducible build, Google Drive setup and deployment docs |

A milestone is only complete when its tests pass and its limitations are
documented.

## Architecture decisions

### AD-001 — Static SPA, history routing, host fallback

Use a small hand-written history router rather than a routing dependency.
Cloudflare Pages serves `index.html` for unknown paths through `_redirects`.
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

### AD-004 — Interval LRU cache with a coalescing range loader

The cache stores non-overlapping byte segments up to a configurable limit.
Reads expand through bounded read-ahead, and a short batching window merges
overlapping/adjacent missing intervals into one HTTP request. In-flight work is
deduplicated and cancelled when all of its waiters abort. Requests are limited
by a semaphore. HTTP retries use exponential backoff with jitter.

The diagnostics object reports only observed values: HTTP attempts, bytes
received, cache hits/misses, bytes served from cache, retries, cancellations and
query durations. No estimated savings are shown.

### AD-005 — Google Drive access

- Scope: `https://www.googleapis.com/auth/drive.file` only.
- `drive.install` is not requested: ParquetCat never creates or modifies files.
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
  `DESCRIBE`, `SHOW`, `EXPLAIN`.
- `SELECT`/`WITH`/`FROM`/`SUMMARIZE` are wrapped in `SELECT * FROM (<query>) …
  LIMIT N+1`, which both bounds materialisation and prevents data-modifying
  statements from parsing.
- Multiple statements are rejected with a small quote/comment-aware scanner.
- DuckDB extension auto-install/auto-load is disabled. External URLs are not
  fetched by ParquetCat SQL; the CSP also blocks unlisted network origins.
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
self-hosted. The only required third-party runtime origin is Google Identity
Services (`accounts.google.com/gsi/`), which Google does not support
self-hosting. No analytics scripts.

### AD-010 — Toolchain versions

Pinned dependencies and committed `package-lock.json`. TypeScript 6.0 is used
because the current stable TypeScript 7 is outside `typescript-eslint`'s
supported range (`<6.1.0`); this is revisited when the linter supports it.
DuckDB-Wasm is pinned to stable 1.32.0 rather than a `-dev` release.

## External verification status

Verified from upstream documentation and/or live unauthenticated probes:

- Drive UI "Open with" passes a URL-encoded `state` containing `ids`,
  `action`, `userId` and optional `resourceKeys`.
- GIS browser token model, supported CSP/COOP origins, and no refresh-token
  storage on the app side.
- Drive `files.get?alt=media` supports `Range` partial downloads.
- Live CORS preflight to the Drive media endpoint from
  `https://parquetcat.frandustry.com` returned 200 and allowed
  `authorization,range`; the unauthenticated GET response carried CORS headers.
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
| DuckDB bundle size (~34 MiB wasm) | Slow first SQL load | Lazy-load only when SQL is opened; show load state; at least one bundle only |

## Testing strategy

- **Unit**: cache/range merging/cancellation/backoff decisions, URL/state
  validation, auth token lifetime, query wrapping/read-only validation, value
  formatting, metadata summaries.
- **Integration**: real HTTP server fixture exercising 206, unexpected 200,
  bad `Content-Range`, short bodies, 401/403/404/416/429/5xx, timeouts,
  gzip/brute tests; hyparquet fixtures including nested types, decimals,
  timestamps, large INT64 and truncated files.
- **E2E**: Playwright against the production build: local file open, metadata,
  preview, schema, diagnostics, SQL query, truncation, CSV/JSON/Parquet export,
  malformed `/open` state, CSP console check, keyboard/mobile smoke.
- **Not automated**: live Google OAuth and Drive UI launch. Documented manual
  verification steps in `docs/google-drive-setup.md`.

## Non-goals for the first release

- Writing or modifying Drive files.
- Browsing arbitrary Drive files (Google Picker) or Google Workspace exports.
- Drive shortcuts and shared-drive admin workflows not exercised by tests.
- Persisting dataset contents, query results or tokens offline.
- Multi-file joins in one SQL snapshot (multiple file IDs are modelled at the
  Drive-session level; the first release queries one active file).
- Claims of compliance certification or external audit.
