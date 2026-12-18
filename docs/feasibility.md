# Phase 0 — Technical feasibility

Date: 2026-12-08
Status: completed with documented gaps. Live Google Drive/GIS verification remains
a manual step requiring a real OAuth client and test account.

This record distinguishes **verified upstream behaviour** and **local automated
tests** from things that still need live credentials or deployment. No live
Google account was available in the development environment, so no authenticated
Drive request, Drive UI launch or GIS consent flow is claimed as tested.

## 1. Google Drive "Open with" protocol

Verified from Google's official
[Drive UI "Open with" documentation](https://developers.google.com/workspace/drive/api/guides/integrate-open):

- Drive launches the configured Open URL with a URL-encoded `state` query
  parameter.
- For app-specific/blob files the default payload is:

  ```json
  {
    "ids": ["FILE_ID"],
    "resourceKeys": { "FILE_ID": "RESOURCE_KEY" },
    "action": "open",
    "userId": "USER_ID"
  }
  ```

- `resourceKeys` is optional. Values are set in the
  `X-Goog-Drive-Resource-Keys` request header.
- Apps must verify `action` is `open` and `ids` is present, call `files.get` to
  check permissions, and handle account/user mismatches.
- The state parameter is URL-encoded JSON and is untrusted input.

**Implementation decision:** parse defensively with size limits, a strict
schema, allowed ID/key character sets, a maximum number of IDs, and a maximum
decoded length. Only `action: "open"` is supported. `create`, Workspace
`exportIds`, unknown actions and malformed states produce a controlled error
page. `state.userId` is kept in memory only to detect a changed Drive context in
the same tab; see the account limitation below.

**Not verified live:** the actual launch from Google Drive UI. This requires an
OAuth client and Drive UI integration configuration. Manual steps are in
`docs/google-drive-setup.md`.

## 2. Google Identity Services browser OAuth

Verified from the official
[token model guide](https://developers.google.com/identity/oauth2/web/guides/use-token-model):

- `google.accounts.oauth2.initTokenClient()` + `requestAccessToken()` is the
  supported browser flow.
- Tokens are short-lived and must be re-obtained with a user gesture.
- Access tokens are returned to JavaScript; there is no refresh token on the
  app side.
- The GIS client must be loaded from `https://accounts.google.com/gsi/client`;
  self-hosting is explicitly unsupported by Google.
- Required CSP sources include `https://accounts.google.com/gsi/` for
  `connect-src` and `frame-src`, and the client URL for `script-src`.
- The GIS docs recommend `Cross-Origin-Opener-Policy:
  same-origin-allow-popups` for popup flows.

**Implementation decision (updated 2026-12-15):** request
`https://www.googleapis.com/auth/drive.file` and
`https://www.googleapis.com/auth/drive.install`. Google requires `drive.install`
for an app to be registered in the Drive “Open with” menu; it is non-sensitive
and grants no file access (ParquetCat still only reads files opened with it and
never creates or modifies files). Store the access token in a module-scoped
variable; expose only status to React. Never write it to localStorage,
sessionStorage, IndexedDB, cookies, URLs or logs. On expiry (401) keep the open
file and metadata, show a reconnect action, and retry reads after the user
obtains a new token.

**Account-mismatch limitation:** the `drive.file` and `drive.install` scopes do
not expose a Google profile ID, so ParquetCat cannot cryptographically
match the token to `state.userId`. It compares `state.userId` only when a second
Drive launch occurs in the same tab, and relies on Google's own authorization
checks for file access. Avoiding extra scopes (`openid`, `userinfo.email`) is a
deliberate privacy trade-off and is documented in `docs/security.md`.

**Not verified live:** consent UI, popup behaviour, token issuance, Drive
“Open with” registration and `drive.file` file grants from an Open-with launch.

## 3. Authenticated HTTP Range requests and CORS

Verified from Google's official
[download documentation](https://developers.google.com/workspace/drive/api/guides/manage-downloads):

- `files.get?alt=media` supports partial downloads with `Range: bytes=START-END`.
- Range is not supported for Workspace document exports, which ParquetCat does
  not support.

Live unauthenticated probes against
`https://www.googleapis.com/drive/v3/files/{id}?alt=media` on 2026-12-08:

- `OPTIONS` preflight with origin `https://parquetcat.frandustry.com`, method
  `GET`, requested headers
  `authorization,range,x-goog-drive-resource-keys` returned HTTP 200,
  `access-control-allow-origin` for that origin, and
  `access-control-allow-headers: authorization,range,x-goog-drive-resource-keys`.
- An unauthenticated `GET` returned HTTP 403 with CORS headers and JSON error
  content. It did not exercise a successful media response.
- The error response's `access-control-expose-headers` did **not** include
  `Content-Range` or `ETag`. A successful `206` may expose them; this cannot be
  confirmed without a token.

**Implementation decision:** always request an explicit byte range; accept only
`206` for partial reads and reject an unexpected `200` carrying the whole file.
Validate `Content-Range` when JavaScript can read it (correct unit, start, end,
total), and always validate the returned byte length. If `Content-Range` is not
exposed, accept an exact-length 206 but record that header validation was
unavailable; reject any inconsistent total when it is present. Use exact file
size from `files.get`; reject a missing/zero/unparseable size.

**Residual risk:** if Drive does not expose `Content-Range`, a malicious or
buggy intermediary could return the wrong bytes with the right length. This is a
browser/CORS constraint, not silently ignored; it is covered in
`docs/security.md`.

## 4. Parquet metadata and preview with hyparquet

Verified from hyparquet 1.34.3 source/types and the project README:

- `AsyncBuffer` requires `byteLength` and an async `slice(start, end)`; perfect
  for range-backed files.
- `parquetMetadataAsync` fetches the last 512 KiB by default; ParquetCat passes
  a 64 KiB initial fetch and lets hyparquet request more footer bytes if needed.
  This avoids turning a small file's footer read into a whole-file read.
- `parquetRead` supports `rowStart`, `rowEnd`, `columns`, chunk callbacks,
  filters, and an optional offset index (`useOffsetIndex`) to limit reads.
- INT64 values are returned as `BigInt`; DECIMAL values are converted to JS
  `Number` using the schema scale (potential precision loss for large
  precision); timestamps become `Date`; unannotated BYTE_ARRAY becomes text by
  default; binary stays `Uint8Array` when `utf8: false` is not enough (logical
  string remains decoded).
- `parquetSchema` builds a schema tree suitable for a nested schema view.
- `hyparquet-compressors` adds gzip, brotli, zstd, lz4 and lzo support on top of
  built-in snappy.

**Implementation decisions:**

- Run hyparquet in a worker.
- Read footer length and validate `PAR1` magic before calling hyparquet; cap
  footer metadata bytes.
- Set `useOffsetIndex: true` for previews and fall back transparently when the
  index is absent.
- Preserve INT64 as decimal strings in the UI and exports; never pass them
  through `Number`.
- Display DECIMAL columns with a precision-loss warning when precision exceeds
  JavaScript's safe decimal digit range, and document the upstream conversion
  behaviour. (Exact decimal passthrough is a future enhancement.)
- Render timestamps as ISO-8601 UTC strings and label the column.
- Show binary values as bounded hex previews, never as HTML.

**Verified locally by automated tests:** footer parse, row/column selection,
INT64 > 2^53, nullable values, nested struct/list values, timestamps, decimals,
multiple row groups, snappy/zstd codecs, truncated file and invalid magic.

## 5. DuckDB-Wasm authenticated random access

Investigated: DuckDB-Wasm 1.32.0 (DuckDB 1.4.3), current DuckDB-Wasm docs,
and upstream issues/discussions.

Findings:

- `AsyncDuckDB` can register a local `File` handle
  (`registerFileHandle`, `BROWSER_FILEREADER`) and in-memory buffers
  (`registerFileBuffer`).
- Remote URL reading in DuckDB-Wasm uses its own HTTP stack/httpfs and is
  subject to browser CORS. Range-request support has changed across versions and
  has known differences from native DuckDB.
- DuckDB's HTTP secrets can carry bearer tokens in current DuckDB releases. The
  Wasm client's forwarding of authorization headers has been changing; older
  DuckDB-Wasm versions explicitly did not support auth headers. Placing a Drive
  token in a SQL-visible secret also risks exposing OAuth credentials to
  arbitrary user SQL and expands the attack surface beyond the storage layer.
- There is no stable public API in DuckDB-Wasm 1.32.0 to register a custom
  authenticated, asynchronous `pread`-style filesystem from JavaScript.
- The Wasm build does not bundle the Parquet/JSON/Excel extensions. The official
  signed `wasm_eh` extensions for DuckDB 1.4.3 can be vendored and loaded via a
  same-origin `custom_extension_repository`; autoload/autoinstall and the HTTP
  filesystem can be disabled. SQL with literal external URLs is rejected in
  addition to CSP enforcement.
- The pinned build's `arrowLosslessConversion` bridge was found to expose
  booleans as raw Int8 bitmap bytes and timestamps as Date64 milliseconds, so it
  is disabled. The standard bridge preserves BigInt, exact Decimal objects, Bool
  and List/Struct values. Timestamps are Date64 milliseconds; formatting carries
  microsecond fractions. Preview timestamps remain millisecond-precision Dates.

**Decision:** do not use DuckDB's remote HTTP path for Google Drive. Do not pass
OAuth tokens into DuckDB.

SQL support is implemented through a verified alternative:

- **Local file:** DuckDB reads the file directly through its browser file
  handle; no upload and no copy into the ParquetCat range cache.
- **Drive file:** the user must explicitly choose **Load bounded snapshot**,
  after seeing the exact size. The app downloads the file with the same
  read-only range adapter under a hard cap (default 128 MiB), registers the
  bytes in DuckDB's virtual filesystem, and discloses that this consumes memory
  and is not a range-based query. Over the cap, SQL is disabled with an
  explanation.
- The bounded Parquet preview, metadata, schema and diagnostics do not depend on
  SQL and remain available for arbitrarily large files.
- Query results are capped; cancellations call DuckDB's cancel API; read-only
  query wrapping prevents DDL/DML; extension auto-load and external network
  access are restricted.

**Verified in Chromium 159 with the production build:** local-file SQL
registration, self-hosted signed extension loading, query execution,
cancellation, CSV/JSON/Parquet export, persisted query history UI, and mocked
Drive SQL snapshot. **Not verified live:** DuckDB-Wasm remote range/auth against
Drive. That path is deliberately not used by the product.

## 6. Cloudflare static asset limit and deployment

Cloudflare documents a 25 MiB limit per static asset for Workers static assets and Pages (verified 2026-12-08; the project deploys as Workers Static Assets via `wrangler.jsonc`).
The DuckDB EH Wasm module is 34,242,586 bytes, so shipping it directly to Pages
is not possible.

Resolution implemented and built:

- At build time, the pinned module is split into 16 MiB / 16 MiB / ~0.7 MiB
  versioned parts plus a manifest.
- At runtime, the browser fetches the same-origin parts, validates their sizes,
  assembles a Blob URL, and passes it to `AsyncDuckDB.instantiate`; the URL is
  revoked after initialization.
- The build fails if the package version or vendored extension hashes change
  without updating the pins.
- The signed Parquet/JSON/Excel extensions are mirrored under
  `/extension-repository/v1.4.3/wasm_eh/` and loaded from the app origin.

This keeps deployment static and avoids R2, a proxy, a CDN, or an application
backend. `find dist -type f -size +25M` is empty in CI.

## 7. Static hosting and CSP

- Vite produces static assets. DuckDB's `.wasm` and worker files are emitted by
  Vite from the npm package, not fetched from a CDN.
- The production CSP is injected at build time and repeated in
  `public/_headers` for Cloudflare Workers Static Assets. `script-src` allows self and the GIS
  client; `connect-src` allows self, Google Identity endpoints and Google APIs;
  `worker-src` is self. The app loads no third-party analytics script; the
  Cloudflare Zaraz loader is first-party (`/cdn-cgi/zaraz/`) and configured at
  the edge.
- `Cross-Origin-Opener-Policy: same-origin-allow-popups` is used for GIS. The
  threaded DuckDB bundle is not used, so COEP/SharedArrayBuffer are not needed.
- Cloudflare connection metadata is processed by the hosting provider;
  this is disclosed in the privacy policy. Consent-gated Google Analytics 4 is
  processed through Cloudflare Zaraz at the edge with URL query parameters
  removed; this configuration lives in the Cloudflare dashboard, not in the
  repository.

**Verified locally:** the production build's meta CSP and browser console (no
violations) with mocked Google APIs; automated WCAG A/AA scans for home, overview,
data and dark-mode data views; mocked Drive range/reauth flows.

**Not verified live:** Cloudflare Workers deployment, host-level `_headers`,
geo-distributed asset delivery, real Google sign-in popups, and cross-browser
CSP/GIS behaviour. These are covered by the manual deployment checklist.

## 8. Remaining blockers and manual verification

The following require real credentials/accounts or a deployment:

1. Create a Google Cloud project, OAuth consent screen and Web client; add the
   production origin and `/open` redirect context.
2. Configure Drive UI Integration with `.parquet` and
   `application/vnd.apache.parquet`; use only "Open with" (no "New").
3. Launch ParquetCat from the Drive UI with a test Parquet file; confirm
   `state`, scope grant, `files.get`, range reads and `Content-Range` exposure.
4. Reauthorize after token expiry mid-preview and confirm the open file state is
   preserved.
5. Test a shared file that supplies a resource key.
6. Test with a read-only user and a revoked/denied file; confirm controlled
   errors.
7. Verify Cloudflare Workers deployment headers and static asset paths in a deployed preview.
8. Test large files (> available memory) for metadata/preview only, and verify
   with browser network tools that only ranges are fetched.
9. Run the manual accessibility and cross-browser checklist in
   `docs/deployment.md`.
10. Verify the Cloudflare Workers preview serves all Wasm parts below 25 MiB,
    the extension repository, SPA fallback, and the CSP headers.
11. Re-run the production-build E2E suite against the deployed preview with a
    real OAuth test account.

Until these are performed, the app and documentation must state that live Drive
integration is prepared and mock-tested, not live-verified.

## 8a. Analytics addendum (2026-12-15)

The original Phase 0 brief prohibited analytics. The product owner subsequently
chose to enable Google Analytics 4 through Cloudflare Zaraz at the Cloudflare
edge, without adding analytics code to the application bundle. Required
safeguards: Zaraz Consent Management blocks GA until opt-in; URL query parameters
are removed before forwarding events so `/open?state=...` identifiers do not
reach Google Analytics; SPA page views are enabled; and the privacy policy/legal
pages now disclose Cloudflare Zaraz, Google Analytics 4, consent cookies and
withdrawal. Consent Mode v2 default-denied is optional with blocking consent
management and only safe if `google_consent_update` is wired after consent.

The production Zaraz configuration is external to this repository and must be
re-verified in the Cloudflare dashboard. No dataset contents, file names, Drive
IDs, SQL or tokens are sent to analytics.

## 8b. Multi-format addendum (2026-12-17)

The product owner requested adding local CSV, TSV, JSON, NDJSON, Excel `.xlsx`,
SQLite3 and DuckDB file reading. Verified in the pinned runtime:

- DuckDB-Wasm 1.4.3 reads CSV/TSV (`read_csv_auto`), JSON/NDJSON
  (`read_json_auto`, vendored `json` extension) and XLSX (`read_xlsx`, vendored
  `excel` extension). Registered local files and in-memory buffers work.
- DuckDB database files can be registered as buffers/file handles and attached
  `READ_ONLY`; tables/views are listed from `duckdb_tables()`/`duckdb_views()`.
  Newer storage versions fail closed with an explicit compatibility error.
- The signed `sqlite_scanner` wasm_eh extension from v1.4.3 loads, but cannot
  open a SQLite database stored in DuckDB-Wasm's virtual filesystem (SQLite
  reports `unable to open database file`). SQLite is therefore handled by
  self-hosted sql.js 1.17.0 in a dedicated Web Worker, with `query_only` enabled
  and a separate read-only SQL analyzer. Its CSV/JSON/Parquet exports are
  produced in the browser (Parquet with hyparquet-writer).
- Non-Parquet Drive files have no footer/range index, so they are downloaded in
  full only after explicit consent under a configured cap. Parquet remains
  byte-range based.
- Browser E2E tests exercise every local format (open, preview, schema, table/
  worksheet switching, SQL, exports, cancellation/read-only rejection) plus a
  mocked Drive CSV consent/snapshot flow. Docs and privacy/security copy were
  updated to match.

### Multi-format streaming preview addendum (2026-12-18)

Drive CSV, TSV, JSON and NDJSON previews now stream sequential byte ranges on
demand instead of requiring an upfront full download. The initial preview uses
512 KiB range chunks with an 8 MiB initial budget, a 64 MiB total preview budget
and a 5,000-row preview cap; paging fetches more chunks as needed. A lightweight
incremental CSV/TSV state machine and JSON array/sequence scanner produce the
preview schema and rows, with the detected encoding (UTF-8/BOM, UTF-16LE, Latin-1)
and bounded memory. The SQL tab still requires an explicit full snapshot under
the existing 128 MiB cap and loads it into DuckDB-Wasm with the detected format
and encoding. Excel/SQLite/DuckDB Drive files still require explicit full-download
consent on open. Legal, privacy, support, README, architecture, security and
Marketplace listing copy were updated to distinguish byte-range previews from
explicit full snapshots.

## 9. Alternatives considered and rejected

| Problem | Alternative | Why not chosen |
|---|---|---|
| Drive SQL authenticated random access | Add a token-bearing proxy or signed URL service | Adds an application backend or credential holder; violates the no-backend/privacy constraints |
| Drive SQL authenticated random access | Pass the OAuth token into a DuckDB HTTP secret and query the Drive URL | Exposes the token to the SQL session, relies on unverified Wasm httpfs behaviour, and conflicts with the "credentials must not become accessible through SQL" requirement |
| Large files with SQL | Silently download the whole file | Violates the no-silent-full-download requirement |
| Drive SQL for files over the cap | Query a truncated/sample dataset without disclosure | Would produce misleading results; not implemented |
| Cloudflare's 25 MiB asset limit | Serve the 34 MiB DuckDB Wasm from jsDelivr/R2 or a proxy | CDN violates the self-hosted/runtime dependency policy; R2 is an external dependency; a proxy is a backend. Same-origin 16 MiB parts are static and work for self-hosters |
| Exact DECIMAL preview | Keep hyparquet's converted Number | Current upstream conversion; surfaced as a warning. A future custom decoder could preserve decimals as scaled integers |
| Drive file discovery in the app | Google Picker / broader scopes | Out of scope for the Open-with-first release; would expand permissions and setup |
| Encrypted Parquet | Ignore encryption or attempt decryption | Not supported; rejected explicitly rather than producing incorrect data |

## 10. Verification environment

- macOS developer environment, Node 24.18.0, Chromium 159 (Playwright headless).
- All local/Drive tests used synthetic Parquet fixtures generated with DuckDB
  2.0.1 and hyparquet-writer; fixtures are committed.
- The Drive API, GIS token flow, resource-key access and CloudFront/Cloudflare
  hosting were mocked or probed unauthenticated. No real Google account token
  was used.
- No public deployment was performed.
