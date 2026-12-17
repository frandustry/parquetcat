# Google Workspace Marketplace store listing assets

Suggested Store Listing values for ParquetCat. Do not submit for review without
the product owner's approval.

## App details

- **Language:** English (United States)
- **Application name:** ParquetCat
- **Category:** Productivity
- **Pricing:** Free of charge
- **Distribution:** All regions (default)

### Short description (200 character limit)

Local-first Parquet, CSV, JSON, Excel, SQLite and DuckDB viewer and SQL workspace. Inspect schemas, preview data and query locally in your browser.

### Detailed description

ParquetCat is a local-first Parquet-first tabular viewer and SQL workspace that runs in your browser.

Open a Parquet, CSV, TSV, JSON, NDJSON, Excel .xlsx, SQLite or DuckDB file from your device, or from Google Drive using Drive's "Open with" menu. For Parquet, ParquetCat reads the footer first and fetches only the byte ranges needed for the selected rows and columns. Other supported formats are processed locally with DuckDB-Wasm or sql.js. Metadata, schemas, previews and SQL results stay in the browser tab.

Features:
- Parquet footer metadata: file size, row count, schema, row groups, codecs, encodings, statistics, creator and format version.
- Tabular previews, schemas and table/worksheet switching for CSV, TSV, JSON, NDJSON, Excel, SQLite and DuckDB.
- SQLite is opened read-only; DuckDB databases are attached read-only.
- Bounded, virtualized data preview with column selection and pagination.
- Support for nested structs and lists, nullable values, timestamps, binary values and exact INT64 rendering.
- SQL powered by DuckDB-Wasm or sql.js in a Web Worker, with bounded result sets and CSV, JSON and Parquet exports.
- Google Drive integration through the official Drive UI "Open with" flow. Drive access is read-only and uses two non-sensitive scopes: drive.file to read files opened with ParquetCat, and drive.install to add ParquetCat to Drive's Open with menu (drive.install grants no file access).
- No account is required for local files. Dataset bytes are processed locally and are not uploaded to ParquetCat.
- Non-Parquet files from Google Drive require an explicit full-download consent under a configured size cap; Parquet uses byte-range previews.
- OAuth access tokens are held in memory only and are never persisted.
- Open-source software licensed under AGPL-3.0.

Google Drive requests are made directly from your browser to Google. Parquet data, SQL queries and query results are processed inside your browser tab and are not sent to FRANDUSTRY LIMITED. The hosted website uses consent-gated Google Analytics 4 through Cloudflare Zaraz for aggregate page views with URL query parameters removed; see the privacy policy for details.

ParquetCat is published by FRANDUSTRY LIMITED (England and Wales, company 16337907).

## Support links

- **Terms of service:** https://parquetcat.frandustry.com/terms
- **Privacy policy:** https://parquetcat.frandustry.com/privacy
- **Support:** https://parquetcat.frandustry.com/support
- **Setup (optional):** https://parquetcat.frandustry.com/about
- **Application website:** https://parquetcat.frandustry.com

## Graphic assets

Icons are in `public/icons/`:

- 128 x 128: `public/icons/parquetcat-128.png`
- 32 x 32: `public/icons/parquetcat-32.png`
- Additional sizes: 16, 48, 64, 96, 120, 256 and 512 px.

Application card banner (220 x 140):

![Application card banner](banner-220x140.png)

- `banner-220x140.png`

Screenshots (1280 x 800, PNG, full bleed, no browser chrome):

1. ![Drive file overview](screenshot-drive-file-1280x800.png)
   `screenshot-drive-file-1280x800.png` — ParquetCat opened from Google Drive
2. ![Data preview](screenshot-data-1280x800.png)
   `screenshot-data-1280x800.png` — virtualized Parquet data preview
3. ![SQL workspace](screenshot-sql-1280x800.png)
   `screenshot-sql-1280x800.png` — DuckDB-Wasm SQL result
4. ![Schema and statistics](screenshot-schema-1280x800.png)
   `screenshot-schema-1280x800.png` — schema, codecs and row-group statistics
5. ![Drive Open with connect screen](screenshot-open-with-1280x800.png)
   `screenshot-open-with-1280x800.png` — Google Drive Open with connection screen
6. ![Local file overview](screenshot-overview-1280x800.png)
   `screenshot-overview-1280x800.png` — footer-first metadata overview

## Before updating the listing

- Update Drive UI Integration extensions and MIME types for the new formats
  (see `docs/google-drive-setup.md`); do not add `application/octet-stream`.
- Confirm the live privacy policy, terms and support pages match the deployed
  multi-format app and analytics configuration.
- Marketplace listing edits may require Google review; update only with owner
  approval.
