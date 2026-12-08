# Phase 0 — Technical feasibility

Date: 2026-12-08
Status: completed with documented gaps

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

**Implementation decision:** request only
`https://www.googleapis.com/auth/drive.file`. Do not request
`drive.install` because ParquetCat never creates files. Store the access token
in a module-scoped variable; expose only status to React. Never write it to
localStorage, sessionStorage, IndexedDB, cookies, URLs or logs. On expiry (401)
keep the open file and metadata, show a reconnect action, and retry reads after
the user obtains a new token.

**Account-mismatch limitation:** with `drive.file` alone, the token response
does not include a Google profile ID, so ParquetCat cannot cryptographically
match the token to `state.userId`. It compares `state.userId` only when a second
Drive launch occurs in the same tab, and relies on Google's own authorization
checks for file access. Avoiding extra scopes (`openid`, `userinfo.email`) is a
deliberate privacy trade-off and is documented in `docs/security.md`.

**Not verified live:** consent UI, popup behaviour, token issuance and `drive.file`
file grants from an Open-with launch.

## 3. Authenticated HTTP Range requests and CORS

Verified from Google's official
[download documentation](https://developers.google.com/workspace/drive/api/guides/manage-downloads):

- `files.get?alt=media` supports partial downloads with `Range: bytes=START-END`.
- Range is not supported for Workspace document exports, which ParquetCat does
  not support.

Live unauthenticated probes against
`https://www.googleapis.com/drive/v3/files/{id}?alt=media` on 2026-12-08:

- `OPTIONS` preflight with origin `https://parquetcat.frandustry.com`, method
  `GET`, requested headers `authorization,range` returned HTTP 200,
  `access-control-allow-origin` for that origin, and
  `access-control-allow-headers: authorization,range`.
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
- `parquetMetadataAsync` initially fetches the last 512 KiB by default, then
  fetches more footer bytes if needed. It reads only the footer, not data.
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

Investigated: DuckDB-Wasm 1.32.0 (DuckDB 1.4 LTS), current DuckDB-Wasm docs,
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

**Not verified live:** DuckDB-Wasm's exact remote range/auth behavior from a
browser against Drive. That path is deliberately not used by the product.

## 6. Static hosting and CSP

- Vite produces static assets. DuckDB's `.wasm` and worker files are emitted by
  Vite from the npm package, not fetched from a CDN.
- The production CSP is injected at build time and repeated in
  `public/_headers` for Cloudflare Pages. `script-src` allows self and the GIS
  client; `connect-src` allows self, Google Identity endpoints and Google APIs;
  `worker-src` is self; no third-party analytics.
- `Cross-Origin-Opener-Policy: same-origin-allow-popups` is used for GIS. The
  threaded DuckDB bundle is not used, so COEP/SharedArrayBuffer are not needed.
- Cloudflare Pages connection metadata is processed by the hosting provider;
  this is disclosed in the privacy policy. It is not used for analytics by the
  application.

**Not verified live:** production hosting headers on Cloudflare Pages and
cross-browser CSP compatibility. These are covered by the production-build E2E
test and the manual deployment checklist.

## 7. Remaining blockers and manual verification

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
7. Verify Cloudflare Pages headers and static asset paths in a deployed preview.
8. Test large files (> available memory) for metadata/preview only, and verify
   with browser network tools that only ranges are fetched.
9. Run the manual accessibility and cross-browser checklist in
   `docs/deployment.md`.

Until these are performed, the app and documentation must state that live Drive
integration is prepared and mock-tested, not live-verified.
