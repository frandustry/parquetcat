# Google Drive setup

This guide configures a development or production deployment of ParquetCat for
Google Drive. ParquetCat does not ship credentials. The app is published on the
Google Workspace Marketplace™; changes to Drive UI Integration and the store
listing require the manual Google Cloud Console steps below.

Official references:

- [Configure a Drive UI integration](https://developers.google.com/workspace/drive/api/guides/enable-sdk)
- [Open with integration](https://developers.google.com/workspace/drive/api/guides/integrate-open)
- [Google Identity Services token model](https://developers.google.com/identity/oauth2/web/guides/use-token-model)
- [Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
- [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy)

## 1. Google Cloud project

1. Create or select a project at https://console.cloud.google.com/.
2. Enable **Google Drive API**.
3. Configure the OAuth consent screen:
   - App name, support email, logo, privacy policy and terms URLs. Use the
     ParquetCat public pages (for example `/privacy`, `/terms`, `/support`).
   - Add both non-sensitive scopes:
     - `https://www.googleapis.com/auth/drive.file` — read files opened with
       ParquetCat.
     - `https://www.googleapis.com/auth/drive.install` — register ParquetCat in
       the user's Google Drive “Open with” menu. It grants no file access.
   - While testing, add your Google account as a **Test user** if the app is in
     testing status.
4. Create an **OAuth 2.0 Client ID** of type **Web application**.
   - Authorised JavaScript origins:
     - `https://parquetcat.frandustry.com`
     - `http://localhost:5173` for local development (and the preview origin if
       you use one, e.g. `http://127.0.0.1:4173`).
   - Authorised redirect URIs are not needed for the GIS token model.
5. Copy the client ID (not a client secret; there is no secret in a browser app)
   into `.env.local`:

   ```dotenv
   VITE_GOOGLE_CLIENT_ID=1234567890-abc...apps.googleusercontent.com
   VITE_SITE_URL=https://parquetcat.frandustry.com
   VITE_REPOSITORY_URL=https://github.com/frandustry/parquetcat
   VITE_SUPPORT_EMAIL=admin@frandustry.com
   ```

6. Rebuild and deploy. The client ID is public configuration.

## 2. Drive UI Integration

In Google Cloud Console, open **Google Drive API → Drive UI Integration** (or the
Drive app section reachable from **Google Workspace Marketplace SDK → App
Configuration**) and configure these fields.

### Core configuration for the Marketplace review (Parquet, CSV, JSON)

| Field | Value |
|---|---|
| Application name | `ParquetCat` |
| Open URL | `https://parquetcat.frandustry.com/open` |
| Default MIME types | `application/vnd.apache.parquet,text/csv,application/json` |
| Default file extensions | `parquet,csv,json` |
| Secondary MIME types | *(leave empty)* |
| Secondary file extensions | *(leave empty)* |
| Open with | enabled |
| Creating files / New URL | disabled |
| Importing | disabled |
| Shared drives support | optional; enable only if shared-drive files are tested |
| OAuth client IDs (if shown) | select the Web OAuth client ID |

Why these values:

- `application/vnd.apache.parquet` is the IANA-registered Parquet media type
  (`parquet` extension). ParquetCat also accepts the common legacy alias
  `application/x-parquet` in file metadata, but the Drive UI form should use the
  registered standard type. Do not add `application/octet-stream`: Drive may use
  that generic type for unknown files, and registering it would offer ParquetCat
  for unrelated binaries.
- `text/csv` is the IANA-registered CSV type (`csv` extension). Do not add
  `application/vnd.ms-excel` (it is associated with legacy `.xls` workbooks,
  which ParquetCat rejects) or `text/plain` (too broad). A CSV uploaded through
  an API with a non-standard MIME type may need to be re-uploaded with
  `text/csv`; the extension field covers the normal `.csv` filename.
- `application/json` is the IANA-registered JSON type (`json` extension). Do not
  add `text/plain` or `application/octet-stream`; non-standard JSON aliases are
  not needed for files uploaded with a `.json` filename.
- Leave Secondary MIME types and Secondary file extensions empty: ParquetCat
  does not convert or export Google Docs/Sheets/Slides files (the app rejects
  Drive launch state containing `exportIds`), and Importing is disabled. Adding
  Workspace conversion types would create a menu entry that cannot work.

### Additional implemented formats (optional for Drive Open with)

ParquetCat also opens TSV, NDJSON/JSONL, Excel `.xlsx`, SQLite and DuckDB files.
If you want Drive's **Open with** menu to expose all of them, add these values to
the **Default** fields (not Secondary):

| Format | Default MIME type | Default file extensions |
|---|---|---|
| TSV | `text/tab-separated-values` | `tsv,tab` |
| Excel `.xlsx` | `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` | `xlsx` |
| SQLite | `application/vnd.sqlite3` | `sqlite,sqlite3,db` |
| NDJSON / JSONL | *(no IANA-registered type; rely on extension)* | `ndjson,jsonl` |
| DuckDB | *(no IANA-registered type; rely on extension)* | `duckdb,ddb` |

If the console requires a MIME value for NDJSON, only add a narrow value such as
`application/x-ndjson` if it accepts it and a real Drive file reports that type;
never add `application/octet-stream`. `.db` is treated as SQLite on Drive;
use `.duckdb` or `.ddb` for DuckDB files. Legacy `.xls`/`.xlsb` are intentionally
unsupported and must not be listed.

After saving, allow time for Drive to propagate the integration (minutes to
hours; icons can take up to 24 hours). Re-check the real metadata returned by
`files.get` for each format in a test account and verify the Open with menu on a
file of each type.

### Marketplace SDK and OAuth checks

Marketplace SDK **App Configuration** must list the same two OAuth scopes as the
OAuth consent screen:

```text
https://www.googleapis.com/auth/drive.file
https://www.googleapis.com/auth/drive.install
```

`drive.install` is non-sensitive and registers ParquetCat in the user's Google
Drive™ “Open with” menu; it grants no file access. `drive.file` allows reading
only files opened with the app. Do not add broader scopes such as
`drive.readonly` or `drive`.

Drive-only apps do not have Marketplace “Draft Testers”. To test before a public
listing change is approved, authorize the app once with both scopes using the
test Google account. Public listing changes may require Google review.

Drive appends a URL-encoded `state` query to the Open URL. ParquetCat expects the
normal app-specific payload:

```json
{
  "ids": ["FILE_ID"],
  "resourceKeys": { "FILE_ID": "RESOURCE_KEY" },
  "action": "open",
  "userId": "USER_ID"
}
```

Only `action: "open"` is accepted. `ids` must contain 1–20 valid Drive file IDs.
`resourceKeys` is optional; when present, the key is validated and sent in
`X-Goog-Drive-Resource-Keys`.

## 3. Runtime behaviour to verify

1. After deploying this build, authorize Google Drive on the site once so the
   token grant includes `drive.install`. Revoke the previous grant or reconnect
   if the old token only had `drive.file`. Wait for Google to propagate the
   integration, then open a small `.parquet` file in Drive → right-click →
   **Open with → ParquetCat**.
2. Confirm the page is `/open?state=…`, the state is parsed, and the overview
   loads. Parquet and CSV/TSV/JSON/NDJSON previews should use byte-range requests
   only; for CSV/TSV/JSON/NDJSON confirm the initial request is bounded (512 KiB
   chunk) and paging fetches more chunks on demand. For Excel/SQLite/DuckDB,
   confirm an explicit full-download consent card appears before any media
   request and that the configured snapshot cap is enforced. Drive SQL requires
   explicit snapshot consent for every format.
3. In browser devtools, confirm:
   - `GET https://www.googleapis.com/drive/v3/files/{id}?fields=…` for metadata;
   - `GET …?alt=media` with `Range: bytes=…`;
   - `Authorization: Bearer …` and, if supplied,
     `X-Goog-Drive-Resource-Keys: fileId/resourceKey`;
   - no token in the URL, localStorage, sessionStorage, cookies or console;
   - only 206 responses for partial reads; a 200 carrying the whole file is
     rejected.
4. Scroll/paginate data and confirm the network log shows range requests rather
   than a whole-file download. A file smaller than the cache may be cached after
   its footer/header ranges are read.
5. In **Diagnostics**, confirm HTTP request count, actual bytes received and cache
   hit rate. Metadata requests are excluded from the range-request metrics (the
   UI states this). For streaming CSV/TSV/JSON/NDJSON previews, confirm bounded
   range chunks appear as paging continues. After loading a Drive SQL snapshot or
   opening Excel/SQLite/DuckDB, confirm the dataset-loading section and snapshot
   chunks appear in the range log.
6. Wait for token expiry or simulate a 401; the viewer must keep the file open,
   show an expired banner, and allow reconnect + retry.
7. Test a file shared by link that provides a resource key. Because the token
   model and browser CORS control header visibility, record whether
   `Content-Range` is exposed. Do not claim it was verified until you have done
   this.
8. Test an inaccessible or revoked file (403/404), a trashed file, a shortcut,
   an unsupported file type (for example `.png` or `.xls`), and a file whose owner
   disabled downloads. All should show controlled errors.
9. Test multiple selected files; ParquetCat shows a file tab per ID and keeps one
   active session at a time.
10. Verify that no Drive write, rename, share or delete request occurs.
11. Open a local `.xlsx` with multiple worksheets, a local `.sqlite` with tables
    and a view, and a `.duckdb` with a table and view; switch the active item and
    verify previews, schema, SQL and read-only rejection.

## 4. CORS and header visibility

Google's media endpoint supports `Range` partial downloads. Live unauthenticated
preflight checks from this repository on 2026-12-08 showed:

- `Access-Control-Allow-Headers: authorization,range,x-goog-drive-resource-keys`
- origin echoed for `https://parquetcat.frandustry.com` and localhost origins.

A successful authenticated 206 response has not been verified with a real token
in this environment. If JavaScript cannot read `Content-Range` because it is not
exposed, ParquetCat validates status and exact body length and records
`Content-Range` as unavailable in Diagnostics. It never accepts an unexpected
full-file 200 for a partial request. This is a documented residual risk.

## 5. SQL on Drive files

DuckDB-Wasm does not provide a reliable public authenticated range filesystem for
Drive. ParquetCat deliberately does **not** pass the OAuth token into DuckDB.
Instead, the SQL tab offers an explicit, capped full-file snapshot:

- The current default cap is 128 MiB (`VITE_DRIVE_SQL_SNAPSHOT_MIB`).
- The user sees the exact file size and must confirm the download.
- Above the cap SQL is disabled; metadata/preview still work.
- The snapshot is held in the tab's memory and discarded on tab close or
  “Discard SQL dataset”.
- No token ever enters SQL or a query result.

Do not represent this as range-based SQL. If Google adds a supported authenticated
custom filesystem for DuckDB-Wasm, this can be revisited.

## 6. OAuth verification and Marketplace

Marketplace listing requirements change. Before any listing change or submission:

- Complete the OAuth consent screen branding and verification requirements for
  the requested scope.
- Use the public privacy, terms, support, about and licence pages.
- Confirm the published privacy policy matches the implementation, including
  local storage and hosting logs.
- Provide a demo video and test instructions if requested.
- Explain the scopes accurately: `drive.file` grants read access to files
  opened with ParquetCat; `drive.install` only adds ParquetCat to Drive's “Open
  with” menu and grants no file access.
- Explain that Parquet and CSV/TSV/JSON/NDJSON previews use byte ranges, while
  Excel/SQLite/DuckDB Drive files and Drive SQL snapshots are downloaded in full
  only after explicit consent under a size cap, processed locally, and never
  uploaded to the app host.
- Do not claim certifications, audits or capabilities that are not implemented.
- Obtain explicit owner approval before submitting.

ParquetCat is a static client-side app; there is no backend verification endpoint
to provide.

## 7. Troubleshooting

| Symptom | Likely cause |
|---|---|
| `redirect_uri_mismatch` | The JavaScript origin or OAuth client type is wrong. The token model needs the Web client and authorised origins, not a backend redirect. |
| 401 after consent | Token expired/revoked, or consent was not completed. Reconnect. |
| 403 “missing a valid API key” | The request did not carry an OAuth token (or the client configuration is wrong). ParquetCat never uses an API key in the browser. |
| 404 with `drive.file` | The file was not granted to the app. Open it through Drive UI; the scope is intentionally not full Drive read access. |
| Excel/SQLite/DuckDB Drive file asks for download consent | Expected: these formats require a full snapshot under the configured cap; CSV/TSV/JSON/NDJSON previews stream byte ranges instead. |
| Drive Excel/SQLite/DuckDB file or SQL snapshot is refused as too large | The file exceeds `driveTabularSnapshotBytes` (`VITE_DRIVE_SQL_SNAPSHOT_MIB`, default 128 MiB). Download locally or raise the cap deliberately. |
| Drive CSV/TSV/JSON/NDJSON preview stops at 5,000 rows or a byte budget | Expected streaming preview cap. Use the SQL tab and confirm the full snapshot for complete results. |
| CSV/JSON/XLSX columns have unexpected types | DuckDB infers types from a sample/first row; use SQL casts or preprocess the file. Warnings are shown in the viewer. |
| SQLite query returns error about being read-only | Expected: SQLite runs with `query_only` and ParquetCat accepts only read-only statements. |
| CORS error on media | Check the origin and preflight headers. `X-Goog-Drive-Resource-Keys` must be allowed. |
| Content-Range is null in JS | CORS did not expose the header. See the residual risk above. |
| Google popup blocked | Allow popups for the site; retry the connect button. |
| SQL disabled on Drive | The file exceeds the SQL snapshot cap or no snapshot was explicitly loaded. |
| ParquetCat missing from Drive “Open with” | The OAuth grant lacks `drive.install` (re-authorize after adding it to the OAuth consent screen and Marketplace SDK scopes), the Drive UI integration or Marketplace App Configuration is not saved, the change has not propagated yet (wait a few hours), or the public Marketplace listing is not published/installed. Drive-only apps have no Draft Testers. |
| Open with appears for Parquet but not for another format | Add its extension and MIME type from the list above in Drive UI Integration, save, and wait for propagation. Do not add `application/octet-stream`. Legacy `.xls` and Workspace files are unsupported. |
