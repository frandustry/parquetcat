import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vitest/config'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' https://accounts.google.com/gsi/client",
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self' blob: https://accounts.google.com/gsi/ https://www.googleapis.com https://oauth2.googleapis.com",
  "frame-src https://accounts.google.com/gsi/",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "upgrade-insecure-requests",
].join('; ')

const DUCKDB_VERSION = '1.32.0'
const DUCKDB_WASM_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  'node_modules/@duckdb/duckdb-wasm/dist/duckdb-eh.wasm',
)
const DUCKDB_PART_BYTES = 16 * 1024 * 1024
const DUCKDB_ASSET_DIR = 'duckdb'
const DUCKDB_MANIFEST_NAME = 'duckdb-eh-manifest.json'
const DUCKDB_MANIFEST_URL = `/${DUCKDB_ASSET_DIR}/${DUCKDB_MANIFEST_NAME}`
const PARQUET_EXTENSION_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  'public/extension-repository/v1.4.3/wasm_eh/parquet.duckdb_extension.wasm',
)
const VENDORED_EXTENSIONS: Array<{ name: string; sha256: string }> = [
  {
    name: 'parquet.duckdb_extension.wasm',
    sha256: '22765c8f7dc741cda2b571a66ac7bb355295d7d69a6c37e5315b265672984f55',
  },
  {
    name: 'json.duckdb_extension.wasm',
    sha256: 'b997276c8e15cc3ebdeda340d73d15dc1c4f4755ad281280451cb0a2f79302e9',
  },
  {
    name: 'excel.duckdb_extension.wasm',
    sha256: 'b2262171df7c810b0cddb2c86e6bbc320526e2ccba1c1395320cccbd488ccc50',
  },
]

/**
 * The vendored extensions are signed by DuckDB, and their bytes are also
 * pinned here so a compromised checkout cannot silently swap a binary.
 */
async function verifyParquetExtension(): Promise<void> {
  for (const extension of VENDORED_EXTENSIONS) {
    const path = join(
      dirname(PARQUET_EXTENSION_PATH),
      extension.name,
    )
    const bytes = await readFile(path)
    const hash = createHash('sha256').update(bytes).digest('hex')
    if (hash !== extension.sha256) {
      throw new Error(
        `Vendored ${extension.name} SHA-256 mismatch: expected ${extension.sha256}, got ${hash}.`,
      )
    }
  }
}

interface WasmManifest {
  version: string
  totalBytes: number
  parts: Array<{ file: string; bytes: number }>
}

async function buildWasmManifest(): Promise<{ manifest: WasmManifest; chunks: Buffer[] }> {
  const packageJson = JSON.parse(
    await readFile(
      resolve(dirname(DUCKDB_WASM_PATH), '../package.json'),
      'utf8',
    ),
  ) as { version?: string }
  if (packageJson.version !== DUCKDB_VERSION) {
    throw new Error(
      `DuckDB-Wasm package version ${packageJson.version ?? 'unknown'} does not match the pinned ${DUCKDB_VERSION}. Update the versioned Wasm part names and manifest together.`,
    )
  }
  const wasm = await readFile(DUCKDB_WASM_PATH)
  const chunks: Buffer[] = []
  const parts: Array<{ file: string; bytes: number }> = []
  for (let offset = 0, index = 0; offset < wasm.byteLength; offset += DUCKDB_PART_BYTES, index += 1) {
    const chunk = wasm.subarray(offset, Math.min(wasm.byteLength, offset + DUCKDB_PART_BYTES))
    chunks.push(chunk)
    parts.push({
      file: `duckdb-eh-${DUCKDB_VERSION}-part${index}.wasm`,
      bytes: chunk.byteLength,
    })
  }
  return {
    manifest: { version: DUCKDB_VERSION, totalBytes: wasm.byteLength, parts },
    chunks,
  }
}

/**
 * Cloudflare caps individual static assets at 25 MiB, while DuckDB-Wasm's EH
 * module is ~34 MiB. Split it into same-origin parts and assemble them into a
 * Blob URL in the browser. This keeps deployment static and self-hosted.
 */
function duckdbWasmParts(): Plugin {
  let manifest: WasmManifest | null = null
  let chunks: Buffer[] = []
  let loaded = false

  const load = async () => {
    if (loaded) return
    const built = await buildWasmManifest()
    manifest = built.manifest
    chunks = built.chunks
    loaded = true
  }

  return {
    name: 'parquetcat-duckdb-wasm-parts',
    async buildStart() {
      await verifyParquetExtension()
    },
    async configureServer(server) {
      await verifyParquetExtension()
      await load()
      server.middlewares.use((request, response, next) => {
        const url = request.url ?? ''
        if (url === DUCKDB_MANIFEST_URL) {
          response.setHeader('Content-Type', 'application/json')
          response.setHeader('Cache-Control', 'no-store')
          response.end(JSON.stringify(manifest))
          return
        }
        if (!url.startsWith(`/${DUCKDB_ASSET_DIR}/`)) return next()
        const name = url.slice(DUCKDB_ASSET_DIR.length + 2).split('?')[0]
        const index = manifest?.parts.findIndex(part => part.file === name) ?? -1
        if (index < 0) return next()
        response.setHeader('Content-Type', 'application/wasm')
        response.setHeader('Cache-Control', 'no-store')
        response.end(chunks[index])
      })
    },
    async writeBundle(options) {
      await load()
      if (!manifest) return
      const outDir = options.dir ?? join(process.cwd(), 'dist')
      const assetDir = join(outDir, DUCKDB_ASSET_DIR)
      await mkdir(assetDir, { recursive: true })
      await writeFile(join(assetDir, DUCKDB_MANIFEST_NAME), JSON.stringify(manifest))
      await Promise.all(
        manifest.parts.map((part, index) =>
          writeFile(join(assetDir, part.file), chunks[index] ?? Buffer.alloc(0)),
        ),
      )
    },
  }
}

/**
 * The production CSP is injected at build time so that Vite's development
 * server (which needs websockets and inline refresh code) keeps working.
 * Cloudflare Workers Static Assets serves the same policy from public/_headers.
 */
function productionCsp(): Plugin {
  return {
    name: 'parquetcat-production-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<!--CSP_META-->',
        `<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}" />`,
      )
    },
  }
}

export default defineConfig({
  plugins: [react(), duckdbWasmParts(), productionCsp()],
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    sourcemap: true,
    chunkSizeWarningLimit: 800,
  },
  worker: {
    format: 'es',
  },
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    exclude: ['tests/e2e/**'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/main.tsx', 'src/workers/**', 'src/engines/duckdb/worker.ts'],
      reporter: ['text', 'html'],
    },
  },
})
