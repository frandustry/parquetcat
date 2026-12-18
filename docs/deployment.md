# Deployment

ParquetCat is a static site. The reference deployment is Cloudflare Workers
Static Assets (Workers Builds connected to Git), but any static host that can
serve the built files and set headers will work.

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
- bundles React, hyparquet, DuckDB-Wasm, sql.js, fflate, hyparquet-writer and the
  Worker scripts (parquet and sqlite workers, plus sql.js Wasm asset);
- splits the pinned DuckDB EH Wasm module into three parts (16 MiB, 16 MiB,
  ~0.7 MiB) plus a manifest, because Cloudflare limits static assets to 25 MiB;
- copies the pinned signed `parquet`, `json` and `excel` DuckDB extensions into
  `extension-repository/v1.4.3/wasm_eh/`;
- verifies the vendored extension SHA-256 values and DuckDB package version;
- injects the production CSP into `index.html`;
- copies `_headers`, favicon and manifest from `public/`;
- the repository root includes `wrangler.jsonc` for Cloudflare Workers Static
  Assets (assets directory `dist`, SPA `not_found_handling`).

Pinned runtime assets:

```
dist/duckdb/duckdb-eh-manifest.json
dist/duckdb/duckdb-eh-1.32.0-part0.wasm
dist/duckdb/duckdb-eh-1.32.0-part1.wasm
dist/duckdb/duckdb-eh-1.32.0-part2.wasm
dist/extension-repository/v1.4.3/wasm_eh/parquet.duckdb_extension.wasm
dist/extension-repository/v1.4.3/wasm_eh/json.duckdb_extension.wasm
dist/extension-repository/v1.4.3/wasm_eh/excel.duckdb_extension.wasm
dist/assets/sql-wasm-*.wasm
```

Verify no file exceeds 25 MiB:

```bash
find dist -type f -size +25M -print
```

The command should produce no output for Cloudflare.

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
| `VITE_SUPPORT_EMAIL` | No | Public support email on the Support page, default `admin@frank-ruan.com` |
| `VITE_CACHE_MIB` | No | Range cache limit, default 64 |
| `VITE_READ_AHEAD_KIB` | No | Read-ahead for reads ≥4 KiB, default 256 |
| `VITE_MAX_CONCURRENT_REQUESTS` | No | Range request concurrency, default 4 |
| `VITE_DRIVE_SQL_SNAPSHOT_MIB` | No | Drive SQL and non-Parquet Drive snapshot cap, default 128 |
| `VITE_SQLITE_SNAPSHOT_MIB` | No | Local SQLite file cap, default 128 |

Do not put secrets in any `VITE_` variable: Vite embeds them in the client
bundle. There is no client secret or backend.

## Cloudflare Workers Static Assets

The repository includes `wrangler.jsonc` at the root, so Cloudflare Workers
Builds does not need to run its interactive Vite setup or inject a Wrangler
configuration into the build.

- Connect the Git repository `frandustry/parquetcat`, branch `main`.
- Build command: `npm run build`
- Deploy command: `npx wrangler deploy` (Wrangler is pinned as a devDependency;
  `npm run deploy` also runs the build locally before deploying)
- Output: `dist` is declared in `wrangler.jsonc` under `assets.directory`.
- Node version: 22.12+ (set `NODE_VERSION=24` in Workers Builds variables).
- Environment variables are **build-time** variables: in the Cloudflare
  dashboard open the Worker → **Settings → Builds → Build variables and secrets**
  (not **Settings → Variables and secrets**, which is for runtime variables and
  is unavailable for static-assets-only Workers). Add the public values above for
  both Production and Preview; `VITE_GOOGLE_CLIENT_ID` is needed for Drive. Vite
  inlines them during `npm run build`, so redeploy after changing them.
- SPA fallback for `/open` and legal routes is configured by
  `assets.not_found_handling: "single-page-application"` and the HTML `/` route.
  **Do not add a `/* /index.html 200` rule to `_redirects`**: Workers Static
  Assets rejects that as an infinite redirect loop. `public/_redirects` has been
  removed intentionally.
- `observability.enabled` is `false` in `wrangler.jsonc`; this avoids collecting
  Worker request logs, which is consistent with the privacy policy. Do not turn
  on Cloudflare Web Analytics or request logging without updating the privacy
  disclosure. Consent-gated Google Analytics 4 via Cloudflare Zaraz is separate
  from Worker observability; see below.
- `workers_dev` and `preview_urls` are `false` in `wrangler.jsonc`, matching the
  dashboard configuration used for this project. Attach the custom domain
  `parquetcat.frandustry.com` under the Worker's Domains & Routes settings. If
  you need a `*.workers.dev` URL for testing, temporarily enable it in the
  dashboard or config.
- `public/_headers` provides:
  - CSP including `wasm-unsafe-eval` and GIS origins;
  - `Referrer-Policy: no-referrer`;
  - `X-Frame-Options: DENY`, nosniff, COOP, CORP, Permissions-Policy, HSTS;
  - immutable caching for hashed assets, Wasm parts and extensions;
  - no-cache for the Wasm manifest (using Workers' `! Cache-Control` detach
    syntax so it does not conflict with the `/duckdb/*` rule).
- Every response matching `/*` gets the security headers, including SPA
  fallback responses such as `/open`. Avoid defining the same header in multiple
  `_headers` rules; Workers joins duplicate headers with commas.
- Keep the Wasm parts and extension repository same-origin. The CSP allows only
  self, `blob:` for the assembled Wasm, GIS and Google APIs.

**Cloudflare asset limit:** each uploaded file must be ≤25 MiB. The Vite plugin
exists specifically for this. Do not replace the split with a full 34 MiB Wasm
asset or a third-party CDN.

### Cloudflare Pages (legacy alternative)

Cloudflare Pages is no longer the reference target, but the static output remains
portable. If you choose Pages instead of Workers Static Assets, remove or ignore
`wrangler.jsonc`, configure a Pages project with build `npm run build` and output
`dist`, and add a Pages-only `_redirects` containing `/* /index.html 200` (the
opposite of the Workers rule). Do not use the Workers `_redirects` rule with
Workers Static Assets.

### Deploy verification

1. `npm ci && npm run build`.
2. Verify `find dist -type f -size +25M` is empty and `dist/_redirects` is absent.
3. Confirm `dist/_headers` is present and has one security-header block under
   `/*` and the manifest no-cache detach rule.
4. Run `npx wrangler deploy --dry-run` locally to validate the Wrangler config.
5. Deploy the commit through Cloudflare Workers Builds.
6. Confirm the deployment log uploads the Wasm parts and extensions and finishes
   with a successful deploy (no `_redirects` error, no interactive Wrangler
   setup prompt, no `dist/wrangler.json` rewrite).
7. Curl the production/preview URL:
   - `/` returns `Content-Security-Policy`, `Referrer-Policy: no-referrer`,
     `X-Frame-Options: DENY` and COOP;
   - `/open` returns the SPA HTML with the same security headers;
   - `/duckdb/duckdb-eh-manifest.json` has `Cache-Control: no-cache`;
   - `/duckdb/duckdb-eh-1.32.0-part0.wasm` and extension files have immutable
     cache headers and `application/wasm`.
8. Open a local Parquet fixture, check metadata/preview, then open SQL and verify
   the three Wasm parts and pinned extensions load from the same origin. Open a
   CSV, XLSX, SQLite and DuckDB fixture and verify their previews and SQL; verify
   the Excel extension and sql.js Wasm load from the same origin.
9. Check the browser console for CSP violations.
10. Check `/open` without a state shows a controlled error; check a mocked or
    real Drive launch only with the test account.
11. Review the privacy policy's hosting statement against the actual host.

## Cloudflare Zaraz and Google Analytics

Analytics is configured in the Cloudflare dashboard, outside this repository.
The expected production setup is:

- Cloudflare **Web tag management → Consent / Tag setup** (Zaraz):
  - Consent Management enabled, consent modal shown to new visitors, Google
    Analytics 4 tool assigned to an analytics purpose
  - **Remove URL query parameters** enabled (essential: `/open?state=...` carries
    Drive file IDs/resource keys)
  - SPA page-view trigger enabled
  - Privacy hardening enabled where possible (trim IP, clean user agent, remove
    external referrers) and cookie domain scoped to the app hostname
  - Google Consent Mode v2 default-denied is optional with a blocking CMP; if
    enabled, consent updates must be wired through `google_consent_update`
- Zaraz is enabled on the `frandustry.com` zone and the app hostname is proxied.
- On Workers Static Assets, if Zaraz's auto-injection does not insert
  `/cdn-cgi/zaraz/i.js`, disable auto-inject and add the same-origin loader to
  `index.html` conditionally for production. The app's CSP already permits
  same-origin scripts and connections; check the browser console after changing
  this configuration.

The app code does not contain GA scripts and does not call `zaraz.track` with
dataset data. The privacy policy, About/Licences/Security pages and README
disclose Cloudflare Zaraz and Google Analytics 4. **Self-hosters who do not
configure Zaraz must remove or adjust those analytics disclosures in their
deployment.**

## Self-hosting elsewhere

Serve `dist/` over HTTPS with:

- SPA fallback to `index.html` for `/open`, `/privacy`, `/terms`, `/support`,
  `/about`, `/licenses`, `/security`.
- `Content-Type: application/wasm` for the DuckDB/extension `.wasm` files (the app
  fetches them as bytes, but correct MIME types are good hygiene).
- The security headers from `public/_headers` translated to the server config.
- No backend routes and no rewrites of API calls. No app-level analytics is
  injected by the repository; if you configure Cloudflare Zaraz/Google Analytics,
  update the privacy policy to match.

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

Cloudflare Workers keeps deployments and version history; roll back through the
dashboard, or revert the commit and redeploy. For self-hosting, keep the previous
`dist/` including its Wasm parts, extension repository and manifest together.
Mixing a new manifest with old Wasm parts will be rejected by the size/total
checks; do not serve a partial deploy.
