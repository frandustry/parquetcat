# Vendored DuckDB extension provenance

ParquetCat pins `@duckdb/duckdb-wasm@1.32.0`, which reports DuckDB runtime
`v1.4.3` (`db.getVersion()`, verified in Chromium). The Wasm build does not bundle
the Parquet or JSON extensions.

The build vendors the official signed `wasm_eh` extensions from DuckDB so that
DuckDB SQL and tabular formats never rely on an extension CDN or auto-install.
They are loaded through `custom_extension_repository` pointing at this
application's own origin. SQLite is intentionally handled by sql.js instead of
`sqlite_scanner`: the pinned DuckDB-Wasm 1.4.3 sqlite extension cannot open files
through DuckDB-Wasm's virtual filesystem in the browser.

| File | Source | SHA-256 | Bytes |
|---|---|---|---|
| `parquet.duckdb_extension.wasm` | `https://extensions.duckdb.org/v1.4.3/wasm_eh/parquet.duckdb_extension.wasm` | `22765c8f7dc741cda2b571a66ac7bb355295d7d69a6c37e5315b265672984f55` | 3,045,039 |
| `json.duckdb_extension.wasm` | `https://extensions.duckdb.org/v1.4.3/wasm_eh/json.duckdb_extension.wasm` | `b997276c8e15cc3ebdeda340d73d15dc1c4f4755ad281280451cb0a2f79302e9` | 820,646 |
| `excel.duckdb_extension.wasm` | `https://extensions.duckdb.org/v1.4.3/wasm_eh/excel.duckdb_extension.wasm` | `b2262171df7c810b0cddb2c86e6bbc320526e2ccba1c1395320cccbd488ccc50` | 601,479 |

Parquet/JSON retrieved: 2026-12-08. Excel retrieved: 2026-12-17.

Repository layout:

```text
public/extension-repository/v1.4.3/wasm_eh/parquet.duckdb_extension.wasm
public/extension-repository/v1.4.3/wasm_eh/json.duckdb_extension.wasm
public/extension-repository/v1.4.3/wasm_eh/excel.duckdb_extension.wasm
```

## Why a custom repository instead of registering bytes as a file

An early attempt registered the downloaded extension as a virtual file and ran
`LOAD 'parquet.duckdb_extension.wasm'`. The signed extension failed signature
validation or was treated as a non-Wasm stream through that path. Using DuckDB's
own extension provider with a same-origin repository path is the supported route
and works with signature verification enabled. No unsigned-extension flag is
used.

## Build-time guarantees

- `vite.config.ts` verifies all three SHA-256 values before building or serving.
- It also verifies that the installed `@duckdb/duckdb-wasm` version matches the
  version used for part names and pins.
- `src/engines/duckdb/engine.ts` verifies the DuckDB runtime version is
  `v1.4.3` before loading the extensions.
- DuckDB's own signature check remains enabled
  (`allowUnsignedExtensions: false`).
- Autoinstall and autoload are disabled after the explicit extension load.
- The HTTP filesystem is disabled for SQL, and literal external URLs are
  rejected in query validation.

## Updating

1. Update `@duckdb/duckdb-wasm` and the Wasm part version/manifest.
2. Identify the new runtime version (`db.getVersion()` or release notes).
3. Download the signed `wasm_eh` Parquet, JSON and Excel extensions for that
   version.
4. Replace the files and update the expected SHA-256 and runtime version pins.
5. Add a new versioned path rather than overwriting an old path if clients may
   still have cached assets.
6. Rebuild; run unit, build, and Playwright tests; manually inspect SQL loading
   and a local query.
