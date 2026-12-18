# Marketplace review response and release checklist

Status: repository changes deployed to production on 2026-12-18 (main commit
`3711f40`). Google Cloud Console changes, live Drive Open with checks, and owner
confirmation of the support email/copy remain. Do not send the response or submit
the listing for review until those steps are complete.

## 1. Repository and deployment changes

- Store Listing copy updated in `docs/store-listing/README.md`,
  `docs/store-listing/short-description.txt` and
  `docs/store-listing/detailed-description.txt`:
  - Public-facing English only; no internal approval notes or prompts.
  - Accurately covers Parquet, CSV and JSON support plus the additional
    implemented local formats.
  - Every mention of Google Drive uses `Google Drive™`; attribution line added at
    the end of the Detailed Description: `Google Drive™ is a trademark of Google
    LLC.`
- Support page (`/support`) now displays a visible clickable support email:
  `admin@frandustry.com` (configurable with `VITE_SUPPORT_EMAIL`).
  Privacy (`/privacy`), Terms (`/terms`) and Support (`/support`) routes were
  checked by the automated E2E test suite.
- CSV/JSON support and the previously implemented multi-format support were
  verified and prepared for production deployment.
- CSV/TSV encoding detection handles UTF-8, UTF-8 BOM, UTF-16LE and Latin-1;
  unsupported encodings and malformed/empty files produce controlled errors.
- `docs/google-drive-setup.md` contains the reviewed Drive UI Integration
  configuration below.

## 2. Google Cloud Console manual checklist

Project: the existing `parquetcat` Google Cloud project (the one containing the
production OAuth Web client and Marketplace SDK configuration).

1. **Google Drive API → Drive UI Integration** (or the Drive app configuration
   reachable from Google Workspace Marketplace SDK):
   - Application name: `ParquetCat`
   - Open URL: `https://parquetcat.frandustry.com/open`
   - Default MIME types:
     `application/vnd.apache.parquet,text/csv,application/json`
   - Default file extensions: `parquet,csv,json`
   - Secondary MIME types: leave empty
   - Secondary file extensions: leave empty
   - Open with: enabled
   - Creating files / New URL: disabled
   - Importing: disabled
   - OAuth client IDs (if shown): select the production Web OAuth client ID
   - Optional additional formats (only if Drive Open with is desired for them):
     add Default MIME `text/tab-separated-values` (TSV),
     `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` (XLSX),
     `application/vnd.sqlite3` (SQLite); add Default extensions
     `tsv,tab,ndjson,jsonl,xlsx,sqlite,sqlite3,db,duckdb,ddb`. Do not add
     `application/octet-stream`, `text/plain`, or `application/vnd.ms-excel`.
   - Save and wait for propagation; then verify Open with on real Parquet, CSV
     and JSON files in a test Google Account.
2. **Google Workspace Marketplace SDK → App Configuration**:
   - Drive app enabled; Public visibility (already configured).
   - OAuth scopes:
     `https://www.googleapis.com/auth/drive.file` and
     `https://www.googleapis.com/auth/drive.install` (no broader Drive scopes).
   - Save Draft/Save if anything changed.
3. **Google Auth Platform / OAuth consent screen**:
   - External, In production; authorized JavaScript origin includes
     `https://parquetcat.frandustry.com`.
   - Data Access lists only `drive.file` and `drive.install`.
   - Privacy policy URL: `https://parquetcat.frandustry.com/privacy`
   - Terms URL: `https://parquetcat.frandustry.com/terms`
   - Support URL: `https://parquetcat.frandustry.com/support`
4. **Google Workspace Marketplace SDK → Store Listing**:
   - Language: English (United States), App name: `ParquetCat`
   - Replace Short Description with `docs/store-listing/short-description.txt`.
   - Replace Detailed Description with
     `docs/store-listing/detailed-description.txt`.
   - Verify Support links point to the live Privacy, Terms and Support pages.
   - Submit for review only after owner approval.
5. **Production verification**:
   - Confirm the Cloudflare Workers build from `main` succeeds.
   - Confirm `/privacy`, `/terms`, `/support` return the correct pages and the
     Support page shows `mailto:admin@frandustry.com`.
   - Test local CSV/JSON/Parquet open, preview and SQL in production.
   - Test Google Drive Open with for Parquet, CSV and JSON with a test account.
6. **Support email confirmation**:
   - Confirm `admin@frandustry.com` is an active, monitored inbox (MX records
     for `frandustry.com` resolve to Google Workspace, but inbox delivery cannot
     be proven from the repository). If a different company address is required,
     set `VITE_SUPPORT_EMAIL`, rebuild and redeploy before submitting.

## 3. English review response draft

Send only after completing the Google Cloud Console checklist and confirming the
support email and live Drive Open with checks.

Subject: Response to Google Workspace Marketplace review – ParquetCat

Hello Google Workspace Marketplace Review Team,

Thank you for reviewing ParquetCat. We have addressed the three items in your
review:

1. **Store Listing descriptions:** We rewrote the Short Description and Detailed
   Description to accurately describe the implemented Apache Parquet, CSV and
   JSON support, along with metadata inspection, data previews and read-only SQL
   queries. We removed internal notes and ensured that every reference to Google
   Drive includes the ™ symbol. The Detailed Description now ends with:
   “Google Drive™ is a trademark of Google LLC.”

2. **Support contact:** We updated https://parquetcat.frandustry.com/support to
   display a visible, clickable support email address
   (admin@frandustry.com). The Privacy Policy
   (https://parquetcat.frandustry.com/privacy), Terms of Service
   (https://parquetcat.frandustry.com/terms) and Support page links were
   verified. No backend, contact form or additional data collection was added.

3. **Google Drive integration:** We verified the Google Drive API Drive UI
   Integration configuration for Parquet, CSV and JSON:
   - Default MIME types: application/vnd.apache.parquet, text/csv, application/json
   - Default file extensions: parquet, csv, json
   - Secondary MIME types and Secondary file extensions: empty
   - Open with enabled; Creating files and Importing disabled
   - Open URL: https://parquetcat.frandustry.com/open
   - OAuth scopes remain limited to drive.file and drive.install
   We did not register application/octet-stream or other overly broad MIME
   types. The updated app has been deployed to production.

Please let us know if any further information is needed.

Best regards,
FRANDUSTRY LIMITED
ParquetCat Support
admin@frandustry.com
