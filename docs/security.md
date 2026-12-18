# Security model

This document describes the threat model and the controls actually implemented
by ParquetCat. It does not claim an external audit, certification or complete
security. Security bugs should be reported through GitHub Security Advisories in
the project repository, not in a public issue.

## Assets to protect

1. **Dataset bytes and derived data** (schema, previews, query results) for
   Parquet, CSV, TSV, JSON, NDJSON, Excel, SQLite and DuckDB files.
2. **Google OAuth access tokens** and file identifiers/resource keys.
3. The **user's Google Drive account** and local/database files from unintended
   writes or broad access.
4. The **integrity of static application assets**, especially DuckDB Wasm, its
   extensions and sql.js Wasm.
5. The user's browser from parser/decompressor vulnerabilities.

## Trust boundaries

- **Untrusted:** Every opened file (Parquet, CSV, TSV, JSON, NDJSON, Excel,
  SQLite, DuckDB), all file metadata/content, SQL input, the URL-encoded Drive
  `state` parameter, HTTP responses, and third-party extension/Wasm assets at
  build time.
- **Partially trusted:** Google Drive metadata. It is validated but remains
  remote data.
- **Trusted:** the application code, bundled dependencies, pinned extension bytes,
  and user-entered SQL (executed locally by the user).
- **Not present:** an application backend, server database, or token store.
  Page analytics is delegated to Cloudflare Zaraz/Google Analytics at the
  Cloudflare edge, after consent.

## Data flows

| Data | Where it goes | Persisted? |
|---|---|---|
| Local file bytes | Browser only; local Blob/File reads | No |
| Drive Parquet file bytes | Browser ⇄ Google Drive API (byte ranges) | No |
| Drive CSV/TSV/JSON/NDJSON preview chunks | Browser ⇄ Google Drive API (sequential byte ranges, bounded preview budgets) | No; tab memory only |
| Drive Excel/SQLite/DuckDB files and SQL snapshots | Browser ⇄ Google Drive API (full download after explicit consent, capped) | No; tab memory only |
| Tabular previews/schema | Browser memory (DuckDB-Wasm/sql.js workers) | No |
| Local SQLite snapshot | Browser tab memory only (sql.js worker; capped) | No |
| Query results | Browser memory, optional local download | No (except explicit download) |
| OAuth access token | Memory → Authorization header to Google | No |
| Refresh token | Never exists in the browser token flow | No |
| Theme preference | localStorage | Yes |
| SQL text history | localStorage, up to 30 entries | Yes (user-clearable) |
| Analytics consent choice | Cloudflare Zaraz first-party cookie (default `cf_consent`) | Yes |
| Consent-gated page views | Browser → Cloudflare Zaraz edge → Google Analytics 4 (query parameters removed; only after consent) | Handled per Google Analytics settings |
| Dataset contents, file names, Drive IDs, resource keys, SQL, results or tokens to analytics | Nowhere | No |

The static host may process ordinary connection metadata (IP, user agent,
requested asset, timestamp) for operations/security. It never receives dataset
bytes or tokens through the app. With consent, Cloudflare Zaraz also processes
page-view events at the edge and forwards them to Google Analytics 4 with URL
query parameters removed; the analytics configuration lives in the Cloudflare
dashboard, not in this repository. The Drive launch URL contains an encoded
state with file IDs, optional resource keys and a user ID; that URL is requested
from the host and may appear in host logs/history. It contains no OAuth token.
It is not sent to analytics because query parameters are removed before events
are forwarded. If the user downloads an export, the browser saves it locally.

## OAuth and Google Drive controls

- Scopes requested: `https://www.googleapis.com/auth/drive.file` and
  `https://www.googleapis.com/auth/drive.install`.
- `drive.install` is non-sensitive and only registers ParquetCat in the user's
  Google Drive “Open with” menu; it grants no file access. File access is limited
  by `drive.file` to files opened with the app.
- Access is read-only: only GET requests to metadata and media endpoints.
- The access token is a private field in `GoogleAuth`; React only receives status
  (idle/connecting/connected/expired/error), never the token.
- Tokens are never written to localStorage, sessionStorage, IndexedDB, cookies,
  URLs, logs, error messages or query history.
- GIS is loaded only after the user chooses to connect; the script is loaded from
  Google's required origin.
- On 401 or expiry, the token is cleared, auth becomes `expired`, and the open
  file remains. Reconnect obtains a fresh token on a user gesture.
- Disconnect revokes the token through GIS.
- Resource keys are validated against a restrictive character set and sent only
  in the `X-Goog-Drive-Resource-Keys` header.
- The file ID is validated and URL-encoded before path construction. The token is
  never included in a URL.
- Referrer policy is `no-referrer`; fetches use `credentials: omit`,
  `cache: no-store`, and `referrerPolicy: no-referrer`.

### Account mismatch limitation

The requested Drive scopes (`drive.file` and `drive.install`) do not include the
Google profile ID. ParquetCat therefore cannot prove that the token belongs to
`state.userId`. It stores the launch's userId in memory only to detect a changed
launch context in the same tab, then ends the previous authorization. Google
remains the authority for whether the token can access the file. Requesting
`openid`/profile scopes to verify identity would expand permissions; this
trade-off is deliberate and documented.

### Known Drive limitations

- A successful 206 response may not expose `Content-Range` to JavaScript because
  of browser CORS header visibility. ParquetCat validates it when readable and
  always validates HTTP status and exact response byte length. It does not accept
  a 200 carrying a whole file in response to a partial request.
- ETag consistency is best-effort because Drive may omit or vary it.
- Drive shortcuts, Workspace exports and Picker browsing are unsupported.
- Files in trash, unsupported file types and downloads disabled by the owner are
  rejected before media reads.
- Excel, SQLite and DuckDB Drive files and all Drive SQL snapshots require
  explicit full-download consent and are refused above the configured snapshot
  cap (default 128 MiB). They are downloaded in bounded range chunks; no silent
  whole-file download occurs. CSV/TSV/JSON/NDJSON previews stream sequential byte
  ranges under row/byte budgets instead.
- Live Drive OAuth/CORS/resource-key behaviour must be verified with a real
  account before claiming production readiness.

## Parquet and decompression controls

- File must have valid `PAR1` header and footer magic and at least 12 bytes.
- Encrypted `PARE` footers are rejected.
- Declared footer length must be positive, ≤64 MiB, and ≤file size−12.
- Metadata read budget = 64 MiB + initial fetch + 4 KiB.
- Row groups ≤100,000; schema elements ≤100,000; schema depth ≤64; row counts
  must add up exactly.
- Selected preview columns are checked for uncompressed chunk size (512 MiB per
  column chunk, 1 GiB total by default) before decompression.
- Each preview operation has a 64 MiB request budget and at most 500 rows /
  500 columns.
- All rendering is bounded. Nested values are depth/size limited; binary previews
  are limited to 64 bytes with a longer detail cap.
- Cell values are rendered by React as text (`textContent`), never with
  `dangerouslySetInnerHTML`, `innerHTML`, `eval` or dataset-provided links.

Residual risk: hyparquet and its decompressors are third-party parsers processing
untrusted input. The caps reduce but cannot eliminate memory-safety or algorithmic
complexity bugs. INT96 timestamps and large DECIMAL values have documented
precision limits in preview. Decompression bombs smaller than the selected-chunk
cap can still consume meaningful memory; the total preview and request budgets
limit the blast radius.

## Tabular format controls

- Format detection validates the extension and, for local `.db` and unknown
  extensions, checks magic bytes. Legacy `.xls`/`.xlsb` is rejected explicitly.
- CSV/TSV/JSON/NDJSON/XLSX are read by DuckDB-Wasm using pinned signed
  extensions. Autoinstall/autoload and HTTP filesystem are disabled, and external
  URL literals in SQL are rejected. Types are inferred and warnings are shown.
- CSV/TSV encoding is detected from a bounded byte sample: UTF-8 (including BOM),
  UTF-16LE with BOM and Latin-1 are supported; UTF-16BE, UTF-32, binary/NUL
  content and non-Latin-1 legacy encodings are rejected with controlled errors.
  JSON/NDJSON must be UTF-8.
- Drive CSV/TSV/JSON/NDJSON streaming previews enforce 512 KiB range chunks, an
  8 MiB initial preview budget, a 64 MiB total preview budget and a 5,000-row
  preview cap. They use the same main-thread token-isolated `GoogleDriveFile`
  adapter and never send OAuth tokens to a parser or SQL worker. Streaming parser
  output is bounded text and rendered as text-only cells.
- DuckDB database files are attached `READ_ONLY` as alias `source_db`; only
  tables/views are listed and SQL is still wrapped as read-only. Storage version
  compatibility is limited to DuckDB 1.4.3 and newer files fail closed.
- Excel `.xlsx` worksheet names are parsed with fflate from `workbook.xml` only;
  the file is not rendered as HTML. Cell contents remain text-only.
- SQLite is opened in a dedicated sql.js Web Worker with `PRAGMA query_only = ON`
  and `PRAGMA trusted_schema = OFF`. The worker only accepts one statement at a
  time; SQLite SQL validation restricts queries to SELECT/WITH/VALUES, EXPLAIN
  and non-assigning PRAGMA. Writes are rejected and are also blocked by
  `query_only`. Cancelling terminates the worker; the retained in-memory snapshot
  is used only to spawn a fresh worker for the next request and is discarded when
  the dataset closes.
- Local SQLite files and Excel worksheet-metadata scans are capped (default
  128 MiB); non-Parquet Drive snapshots use the Drive snapshot cap. Exceeding a
  cap produces a controlled error.
- Known type caveats are disclosed in the UI: CSV/JSON/Excel types are inferred;
  SQLite integers become JavaScript numbers and may lose precision above ±2^53.

## SQL security

- DuckDB-Wasm and sql.js run in Web Workers with no access to OAuth tokens
  (tokens are on the main thread and are never posted to workers).
- DuckDB SQL accepts only read-only statements. SELECT/WITH/FROM/SUMMARIZE is
  wrapped in `SELECT * FROM (<query>) LIMIT N+1`, preventing DDL/DML and bounding
  materialization. DESCRIBE/SHOW/EXPLAIN are metadata-only; EXPLAIN ANALYZE is
  rejected. SQLite SQL uses its own analyzer for SELECT/WITH/VALUES, EXPLAIN and
  non-assigning PRAGMA, with `query_only` as defence-in-depth.
- Multiple statements and semicolons outside quoted text are rejected by a
  quote/comment-aware scanner.
- SQL containing `http://`, `https://`, `s3://`, `gs://` or `azure://` literals
  is rejected.
- DuckDB's autoinstall/autoload is disabled; the HTTP filesystem is disabled; the
  Content Security Policy blocks unlisted network origins. Pinned Parquet, JSON
  and Excel extensions are loaded only from the app's same-origin repository.
- SQLite has no file/network extensions enabled; the database is memory-only in
  the worker and os/file access is not exposed to SQL.
- Results are bounded by rows (5,000), columns (500) and approximate text bytes
  (32 MiB); exports re-run the bounded query and are dropped from the virtual FS
  afterwards. SQLite exports re-run the bounded query and serialize CSV/JSON/Parquet
  locally.
- Query history stores SQL text only, not results or credentials.

Residual risk: SQL is user-controlled. A malicious user can attempt resource
exhaustion within the caps (for example an expensive aggregation); DuckDB's
worker, cancellation, spilling and browser limits are the remaining controls.
Users must not run SQL they do not understand against sensitive data. Static
analysis cannot make DuckDB a formal sandbox; the CSP and disabled filesystems
are defence-in-depth.

## Web security controls

- Production CSP (meta and `_headers`):
  - default-src self; scripts self, GIS client, `wasm-unsafe-eval`;
  - styles self plus `unsafe-inline` (required for React inline style props and
    GIS styles);
  - connect-src self, `blob:`, GIS endpoints, Google APIs, OAuth endpoint;
  - frame-src GIS; worker-src self; object-src none; base-uri none; form-action
    none; frame-ancestors none (header);
  - no third-party analytics SDK is loaded by app code and no third-party CDN is
    used. Cloudflare Zaraz injects its first-party `/cdn-cgi/zaraz/` loader at the
    edge when enabled; Google Analytics 4 is called by Zaraz server-side after
    consent.
- `referrerPolicy: no-referrer` header/meta.
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Cross-Origin-Opener-Policy: same-origin-allow-popups`,
  `Cross-Origin-Resource-Policy: same-origin`, restrictive Permissions-Policy.
- COOP remains compatible with GIS popups. The threaded DuckDB bundle and
  SharedArrayBuffer are not used, so COEP is not required.
- All runtime assets, including DuckDB Wasm parts, DuckDB extensions, sql.js Wasm
  and worker scripts, are served from the app origin. Google Identity Services
  is loaded from Google's required origin. Consent-gated analytics is handled by
  Cloudflare Zaraz's same-origin loader and Google Analytics 4 via Cloudflare's
  edge; no GA script is loaded directly by the app.
- DuckDB Wasm parts are assembled into a revokeable Blob URL. Extension binaries
  are SHA-256 pinned and verified at build time; they are also signed by DuckDB,
  and signature verification remains enabled.

## Analytics controls

- Cloudflare Zaraz Consent Management is enabled with a consent modal; the
  Google Analytics 4 tool is assigned to a purpose and must not load before
  consent. (This is dashboard configuration outside the repository and should be
  re-checked in Cloudflare whenever tools are changed.)
- **Remove URL query parameters** is enabled, preventing `/open?state=...` Drive
  IDs/resource keys from reaching analytics page locations.
- SPA page-view tracking is enabled for client-side route changes.
- Analytics events are page views only. ParquetCat never calls `zaraz.track` with
  dataset contents, file names, Drive file IDs, resource keys, SQL text, query
  results, diagnostics or OAuth tokens.
- Privacy policy/legal pages disclose Cloudflare Zaraz, Google Analytics 4,
  consent cookies and how to withdraw consent. Self-hosters who do not configure
  Zaraz must adjust the privacy policy accordingly.

## Supply chain

- Exact dependency versions and a committed `package-lock.json`.
- DuckDB-Wasm 1.32.0 is pinned; parts are generated from the pinned package.
- Vendored Parquet/JSON/Excel DuckDB extensions are pinned by version and
  SHA-256; the build fails if the bytes or package version change without
  updating the pins. sql.js and fflate versions are pinned in the lockfile and
  their Wasm/JS assets are bundled same-origin.
- No runtime installations from npm or extension CDNs.
- Google Identity Services cannot be self-hosted (Google requirement). Cloudflare
  Zaraz and Google Analytics 4 are configured at the edge; their scripts and
  data processing are governed by Cloudflare's and Google's terms.
- `npm audit` may still report transitive advisories; review before deployment.

## Browser and hosting limitations

- Metadata, previews and SQL are memory-bound. Very large previews are rejected.
- Drive SQL is a full, capped snapshot, not a range query. Drive CSV/TSV/JSON/
  NDJSON previews stream bounded byte ranges and stop at configured row/byte
  caps; Excel/SQLite/DuckDB Drive files are full snapshots. Non-Parquet local
  formats other than streamed Parquet are processed from a file handle or a
  memory snapshot; SQLite requires a full in-memory copy and is capped.
- Browser CORS controls which response headers are visible; see above.
- Hosting logs are the host's responsibility; disclose them in the deployment's
  privacy notice. Cloudflare Workers Static Assets is the reference host.
- The application does not defend against a compromised browser, operating
  system, DNS/TLS path, or malicious browser extension.
- No independent security audit or certification has been performed.

## Reporting

Open a private GitHub Security Advisory at
`https://github.com/frandustry/parquetcat/security/advisories/new`. Do not include
real datasets, access tokens or Drive file IDs. Provide a minimal reproduction
with synthetic data. Coordinated disclosure is preferred.
