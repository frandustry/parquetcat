# Deployment

ParquetCat is a static site. The reference deployment is Cloudflare Pages, but
any static host that can serve the built files and set headers will work.

No public deployment or Google Marketplace submission should occur without the
project owner's approval.

## Build

```bash
npm ci
npm run build
```

Output: `dist/`.

The build:

- type-checks all configs;
- bundles React, hyparquet, DuckDB-Wasm glue and the Worker scripts;
- splits the pinned DuckDB EH Wasm module into three parts (16 MiB, 16 MiB,
  ~0.7 MiB) plus a manifest, because Cloudflare Pages limits assets to 25 MiB;
- copies the pinned signed `parquet` and `json` DuckDB extensions into
  `extension-repository/v1.4.3/wasm_eh/`;
- verifies the vendored extension SHA-256 values and DuckDB package version;
- injects the production CSP into `index.html`;
- copies `_headers`, `_redirects`, favicon and manifest from `public/`.

Pinned runtime assets:

```
dist/duckdb/duckdb-eh-manifest.json
dist/duckdb/duckdb-eh-1.32.0-part0.wasm
dist/duckdb/duckdb-eh-1.32.0-part1.wasm
dist/duckdb/duckdb-eh-1.32.0-part2.wasm
dist/extension-repository/v1.4.3/wasm_eh/parquet.duckdb_extension.wasm
dist/extension-repository/v1.4.3/wasm_eh/json.duckdb_extension.wasm
```

Verify no file exceeds 25 MiB:

```bash
find dist -type f -size +25M -print
```

The command should produce no output for Cloudflare Pages.

### Updating DuckDB

Do not update `@duckdb/duckdb-wasm` casually. It is coupled to:

1. the Wasm part names/version in `vite.config.ts`;
2. the expected DuckDB runtime version in `src/engines/duckdb/engine.ts`;
3. the extension repository version (`v1.4.3`) and SHA-256 pins in
   `vite.config.ts`.

Update all three together, regenerate the extension assets from
`https://extensions.duckdb.org/$DUCKDB_VERSION/wasm_eh/`, update the hashes, and
rerun the full test suite. The build fails on a package/hash mismatch. See
[docs/extension-provenance.md](extension-provenance.md) for the current hashes and
source URLs.

## Environment variables

Public build-time values only:

| Variable | Required | Purpose |
|---|---|---|
| `VITE_GOOGLE_CLIENT_ID` | For Drive | Public OAuth Web client ID |
| `VITE_REPOSITORY_URL` | No | Source link used in the legal/support pages |
| `VITE_SITE_URL` | No | Canonical site URL |
| `VITE_CACHE_MIB` | No | Range cache limit, default 64 |
| `VITE_READ_AHEAD_KIB` | No | Read-ahead for reads ≥4 KiB, default 256 |
| `VITE_MAX_CONCURRENT_REQUESTS` | No | Range request concurrency, default 4 |
| `VITE_DRIVE_SQL_SNAPSHOT_MIB` | No | Drive SQL snapshot cap, default 128 |

Do not put secrets in any `VITE_` variable: Vite embeds them in the client
bundle. There is no client secret or backend.

## Cloudflare Pages

- Framework preset: none / Vite.
- Build command: `npm run build`
- Build output: `dist`
- Node version: 22.12+ (24 recommended; set `NODE_VERSION=24` if needed).
- Environment variables: set the public values above.
- `public/_headers` provides:
  - CSP including `wasm-unsafe-eval` and GIS origins;
  - `Referrer-Policy: no-referrer`;
  - `X-Frame-Options: DENY`, nosniff, COOP, CORP, Permissions-Policy;
  - immutable caching for hashed assets, Wasm parts and extensions;
  - no-cache for `index.html` and the Wasm manifest.
- `public/_redirects` provides SPA fallback (`/* /index.html 200`) so `/open`
  and legal deep links work.
- Keep the Wasm parts and extension repository same-origin. The CSP allows only
  self, `blob:` for the assembled Wasm, GIS and Google APIs.

**Cloudflare asset limit:** each uploaded file must be ≤25 MiB. The Vite plugin
exists specifically for this. Do not replace the split with a full 34 MiB Wasm
asset or a third-party CDN.

### Deploy verification

1. `npm ci && npm run build`.
2. Verify `find dist -type f -size +25M` is empty.
3. Confirm the generated `dist/_headers` is present and includes the same CSP as
   the meta tag.
4. Deploy to a preview URL, not a public production domain, until approved.
5. Open `/`, open a local fixture, complete a metadata read and data preview.
6. Open SQL; verify the Wasm manifest, three same-origin parts and the pinned
   extensions load. Confirm no third-party requests other than GIS (only after
   Connect Drive) and Google API calls.
7. Check the browser console for CSP violations.
8. Check `/open` without a state shows a controlled error; check a mocked or
   real Drive launch only with the owner's test account.
9. Review the privacy policy's hosting statement against the actual host.

## Self-hosting elsewhere

Serve `dist/` over HTTPS with:

- SPA fallback to `index.html` for `/open`, `/privacy`, `/terms`, `/support`,
  `/about`, `/licenses`, `/security`.
- `Content-Type: application/wasm` for the DuckDB/extension `.wasm` files (the app
  fetches them as bytes, but correct MIME types are good hygiene).
- The security headers from `public/_headers` translated to the server config.
- No backend routes, no rewrites of API calls, no analytics injection.

Because the Wasm is split into same-origin parts, a plain static server works; no
Cloudflare-specific computation is required. If the host does not support a
`_headers` file, configure the equivalent headers in nginx, Caddy, Apache or the
CDN. At minimum: CSP, `Referrer-Policy: no-referrer`, frame denial, nosniff,
COOP `same-origin-allow-popups`, and no-store caching for `index.html`/manifest.

Example nginx sketch (adapt carefully):

```nginx
location / {
  try_files $uri /index.html;
}

location ~ \.(wasm|js|css|svg)$ {
  add_header Cache-Control "public, max-age=31536000, immutable" always;
}

location = /index.html {
  add_header Cache-Control "no-cache" always;
  add_header Referrer-Policy "no-referrer" always;
  # add the full CSP here
}
```

Do not place an HTML/CSP meta tag mismatch in production: the meta CSP is already
built into `index.html`. Keep host headers at least as strict.

## Reproducibility

- `npm ci` installs from the committed lockfile.
- Dependency versions are exact in `package.json`.
- The Wasm split is produced deterministically from the pinned DuckDB package.
- The vendored extension bytes are pinned by SHA-256; the build fails on drift.
- Source maps are emitted for debugging; omit them from a release if required by
  policy.

## Rollback

Cloudflare Pages keeps deployments. For self-hosting, keep the previous `dist/`
including its Wasm parts, extension repository and manifest together. Mixing a
new manifest with old Wasm parts will be rejected by the size/total checks; do not
serve a partial deploy.
