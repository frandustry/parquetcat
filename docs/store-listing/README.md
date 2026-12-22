# Google Workspace Marketplace™ store listing

## App details

- **Language:** English (United States)
- **Application name:** ParquetCat
- **Category:** Productivity
- **Pricing:** Free of charge
- **Distribution:** All regions (default)

## Short description (200 character limit)

Local-first viewer for Parquet, CSV and JSON files. Inspect metadata, preview data and run read-only SQL queries in your browser.

Canonical copy file: [`short-description.txt`](short-description.txt)

## Detailed description

ParquetCat is a local-first data viewer for Apache Parquet, CSV, and JSON files that can also run read-only SQL queries in your browser. It also opens TSV, NDJSON, Excel .xlsx, SQLite, and DuckDB files locally.

Open a file from your device, or open Parquet, CSV, and JSON files from Google Drive™ using the Google Drive™ “Open with” menu. ParquetCat reads Parquet footer metadata first and streams or fetches only the data needed for the selected rows and columns. Supported files are processed locally in your browser; SQL queries use DuckDB-Wasm or sql.js in a Web Worker after the dataset is loaded. Metadata, schemas, previews, and SQL results stay in your browser tab.

Key features:
- Inspect metadata and schemas, including Parquet row groups, codecs, encodings, and writer statistics.
- Preview data with column selection, pagination, and virtualized tables.
- Run read-only SQL queries against the opened dataset with bounded result sets and export results as CSV, JSON, or Parquet. `.sql` script or dump files are not imported or executed.
- Switch between worksheets in Excel .xlsx workbooks and between tables and views in SQLite and DuckDB databases.
- Open Parquet, CSV, and JSON files directly from Google Drive™ using the official Google Drive™ “Open with” flow.
- Use light and dark themes, keyboard navigation, and accessible controls.

Privacy and security:
- Dataset contents are processed locally in your browser and are not uploaded to FRANDUSTRY LIMITED.
- Google Drive™ access is read-only and uses the non-sensitive drive.file and drive.install scopes. OAuth access tokens are kept in memory only and are never persisted.
- Parquet files from Google Drive™ use byte-range requests. CSV and JSON previews from Google Drive™ stream byte ranges on demand; loading SQL requires an explicit full-download confirmation under a configured size limit.
- SQLite files are opened read-only. DuckDB database files are attached read-only.
- No account is required for local files.
- No advertising is included.
- Open-source software licensed under AGPL-3.0.

The hosted website uses consent-gated aggregate page analytics with URL query parameters removed; see the Privacy Policy for details.

ParquetCat is published by FRANDUSTRY LIMITED (England and Wales, company number 16337907).

Google Drive™ is a trademark of Google LLC.

Canonical copy file: [`detailed-description.txt`](detailed-description.txt)

## Support links

- **Terms of service:** https://parquetcat.frandustry.com/terms
- **Privacy policy:** https://parquetcat.frandustry.com/privacy
- **Support:** https://parquetcat.frandustry.com/support
- **Setup:** https://parquetcat.frandustry.com/about
- **Application website:** https://parquetcat.frandustry.com

## Graphic assets

Icons are in `public/icons/`:

- 128 × 128: `public/icons/parquetcat-128.png`
- 32 × 32: `public/icons/parquetcat-32.png`
- Additional sizes: 16, 48, 64, 96, 120, 256 and 512 px.

Application card banner (220 × 140):

![Application card banner](banner-220x140.png)

- `banner-220x140.png`

Screenshots (1280 × 800, PNG, full bleed, no browser chrome):

1. ![ParquetCat opened from Google Drive™](screenshot-drive-file-1280x800.png)
   `screenshot-drive-file-1280x800.png` — ParquetCat opened from Google Drive™
2. ![Data preview](screenshot-data-1280x800.png)
   `screenshot-data-1280x800.png` — virtualized data preview
3. ![SQL workspace](screenshot-sql-1280x800.png)
   `screenshot-sql-1280x800.png` — in-browser SQL result
4. ![Schema and statistics](screenshot-schema-1280x800.png)
   `screenshot-schema-1280x800.png` — schema, codecs, and row-group statistics
5. ![Google Drive™ Open with connect screen](screenshot-open-with-1280x800.png)
   `screenshot-open-with-1280x800.png` — Google Drive™ Open with connection screen
6. ![Local file overview](screenshot-overview-1280x800.png)
   `screenshot-overview-1280x800.png` — Parquet footer metadata overview
