# Google Drive setup

This guide configures a development or production deployment of ParquetCat for
Google Drive. ParquetCat does not ship credentials and has not been submitted to
the Google Workspace Marketplace.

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
   ```

6. Rebuild and deploy. The client ID is public configuration.

## 2. Drive UI Integration

In Google Cloud Console, configure **Drive UI Integration** (Google Workspace
Marketplace → Drive app):

- **Application name:** ParquetCat
- **Open URL:** `https://parquetcat.frandustry.com/open`
- **Default file extensions:**
  `parquet,csv,tsv,tab,json,ndjson,jsonl,xlsx,sqlite,sqlite3,db,duckdb,ddb`
- **Default MIME types:**
  `application/vnd.apache.parquet,text/csv,text/tab-separated-values,application/json,application/x-ndjson,application/ndjson,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.sqlite3,application/x-sqlite3`
- Do **not** add `application/octet-stream`: that would offer ParquetCat for every
  binary file. DuckDB `.duckdb`/`.ddb` and legacy `.db` files rely on the
  extension list; `.xls`/`.xlsb` are intentionally unsupported.
- **Secondary MIME types/extensions:** leave empty. ParquetCat does not export
  Google Workspace documents.
- **Open with:** enabled.
- **New/Importing:** disabled. ParquetCat is read-only and cannot create a file.
- **Shortcuts:** ParquetCat intentionally rejects shortcuts; do not claim support.
- **OAuth client IDs (if shown):** select/enter the Web OAuth client ID.
- If the console requires a verification or branding review, complete it in the
  project owner's account. **Do not submit for review without explicit approval
  from the product owner.**

Marketplace SDK **App Configuration** must list the same two OAuth scopes as the
OAuth consent screen. `drive.install` is what registers ParquetCat in the
user's Drive “Open with” menu when they authorize the app. Drive-only apps do
not have Marketplace “Draft Testers”; to test before a public listing is
approved, authorize the app once with both scopes using the test Google account.
Drive propagates the integration asynchronously, sometimes only after a few
hours (icons can take up to 24 hours). A public Marketplace listing still
requires a complete Store Listing and Google review before other users can find
or install it.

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
   loads. For non-Parquet formats, confirm an explicit full-download consent card
   appears before any media request and that the configured snapshot cap is
   enforced. For Parquet, confirm only range requests are made.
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
   UI states this). For non-Parquet formats, confirm the dataset-loading section
   and that Drive snapshot chunks appear in the range log.
6. Wait for token expiry or simulate a 401; the viewer must keep the file open,
   show an expired banner, and allow reconnect + retry.
7. Test a file shared by link that provides a resource key. Because the token
   model and browser CORS control header visibility, record whether
   `Content-Range` is exposed. Do not claim it was verified until you have done
   this.
8. Test an inaccessible or revoked file (403/404), a trashed file, a shortcut,
   a non-Parquet file, and a file whose owner disabled downloads. All should show
   controlled errors.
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

Marketplace listing requirements change. Before any submission:

- Complete the OAuth consent screen branding and verification requirements for
  the requested scope.
- Use the public privacy, terms, support, about and licence pages.
- Confirm the published privacy policy matches the implementation, including
  local storage and hosting logs.
- Provide a demo video and test instructions if requested.
- Explain the scopes accurately: `drive.file` grants read access to files
  opened with ParquetCat; `drive.install` only adds ParquetCat to Drive's “Open
  with” menu and grants no file access.
- Explain that Parquet uses byte ranges while other supported Drive formats are
  downloaded in full only after explicit consent under a size cap, processed
  locally, and never uploaded to the app host.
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
| Non-Parquet Drive file asks for download consent | Expected: CSV/TSV/JSON/NDJSON/XLSX/SQLite/DuckDB files cannot use Parquet footer/range previews and require a full snapshot under the configured cap. |
| Non-Parquet Drive file is refused as too large | The file exceeds `driveTabularSnapshotBytes` (`VITE_DRIVE_SQL_SNAPSHOT_MIB`, default 128 MiB). Download locally or raise the cap deliberately. |
| CSV/JSON/XLSX columns have unexpected types | DuckDB infers types from a sample/first row; use SQL casts or preprocess the file. Warnings are shown in the viewer. |
| SQLite query returns error about being read-only | Expected: SQLite runs with `query_only` and ParquetCat accepts only read-only statements. |
| CORS error on media | Check the origin and preflight headers. `X-Goog-Drive-Resource-Keys` must be allowed. |
| Content-Range is null in JS | CORS did not expose the header. See the residual risk above. |
| Google popup blocked | Allow popups for the site; retry the connect button. |
| SQL disabled on Drive | The file exceeds the SQL snapshot cap or no snapshot was explicitly loaded. |
| ParquetCat missing from Drive “Open with” | The OAuth grant lacks `drive.install` (re-authorize after adding it to the OAuth consent screen and Marketplace SDK scopes), the Drive UI integration or Marketplace App Configuration is not saved, the change has not propagated yet (wait a few hours), or the public Marketplace listing is not published/installed. Drive-only apps have no Draft Testers. |
| Open with appears for Parquet but not for another format | Add its extension and MIME type from the list above in Drive UI Integration, save, and wait for propagation. Do not add `application/octet-stream`. Legacy `.xls` and Workspace files are unsupported. |
