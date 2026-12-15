# Security Policy

ParquetCat is a local-first browser application. Please report vulnerabilities
privately through GitHub Security Advisories:

https://github.com/dotfrankruan/parquetcat/security/advisories/new

Do not open a public issue for a security vulnerability. Do not include real
datasets, Google OAuth access tokens, Drive file IDs, or personal data in a
report. A minimal synthetic reproduction is ideal.

## Scope

In scope:

- OAuth token exposure, persistence, logging or URL leakage.
- Unauthorized Google Drive writes or scope expansion.
- Bypasses of the read-only SQL wrapper, external URL rejection, or resource
  limits that could lead to code execution or cross-origin data access.
- XSS/HTML injection through Parquet cell values, metadata, file names or Drive
  state parameters.
- Path traversal or unsafe file names in exports.
- Cache/request handling that silently downloads a full file in response to a
  partial range request.
- Supply-chain issues in the pinned Wasm/extension assets.

Out of scope/known limitations (documented in `docs/security.md`):

- The static host's ordinary connection logging.
- Google Identity Services' own implementation.
- Missing `Content-Range` visibility due to CORS.
- Denial of service through computationally expensive but user-supplied SQL.
- Preview precision limitations for decimals/timestamps and unsupported
  encrypted Parquet/Drive shortcuts.
- Live Google Drive/GIS behaviour that has not been verified with credentials.

## Supported versions

The latest release on the default branch is supported. Older commits are not
maintained.

## Response

This is a small open-source project without a bug bounty or formal SLA. Reports
are handled on a best-effort basis. Coordinated disclosure is appreciated.

No external security audit or certification has been performed. Nothing in the
repository should be read as a claim otherwise.
