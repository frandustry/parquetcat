#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const tree = JSON.parse(
  execFileSync('npm', ['ls', '--omit=dev', '--all', '--json'], {
    cwd: root,
    maxBuffer: 10 * 1024 * 1024,
  }).toString(),
)

const packages = new Map()
function walk(node) {
  for (const [name, dependency] of Object.entries(node.dependencies ?? {})) {
    const key = `${name}@${dependency.version ?? 'unknown'}`
    if (!packages.has(key)) {
      packages.set(key, {
        name,
        version: dependency.version ?? 'unknown',
        license: null,
        repository: null,
      })
    }
    walk(dependency)
  }
}
walk(tree)

for (const entry of packages.values()) {
  try {
    const packageJson = JSON.parse(
      await readFile(join(root, 'node_modules', entry.name, 'package.json'), 'utf8'),
    )
    const license = packageJson.license
    entry.license =
      typeof license === 'string'
        ? license
        : Array.isArray(license)
          ? license.map(item => (typeof item === 'string' ? item : item?.type)).filter(Boolean).join(', ')
          : license?.type
            ? license.type
            : null
    const candidate =
      typeof packageJson.repository === 'string'
        ? packageJson.repository
        : packageJson.repository?.url
          ? String(packageJson.repository.url)
          : null
    entry.repository =
      candidate && /^https?:\/\//.test(candidate)
        ? candidate.replace(/^git\+/, '').replace(/\.git$/, '')
        : null
  } catch {
    // Missing nested copies are covered by the top-level package or the lockfile.
  }
}

const sorted = [...packages.values()]
  .filter(entry => !entry.name.startsWith('@types/') && !entry.name.startsWith('@axe-core/'))
  .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))

const lines = [
  '# Third-party notices',
  '',
  'ParquetCat is licensed AGPL-3.0. This inventory is generated from the',
  'installed production dependency tree. It is informational, not legal advice.',
  '',
  'Additional runtime components:',
  '',
  '- **Google Identity Services** — loaded from `https://accounts.google.com/gsi/client`',
  '  under Google’s terms; not redistributed by ParquetCat.',
  '- **DuckDB Wasm extensions (parquet, json, excel)** — signed DuckDB extension binaries,',
  '  mirrored from `https://extensions.duckdb.org/v1.4.3/wasm_eh/` and pinned by SHA-256.',
  '- **DuckDB-Wasm Web Worker and Wasm module** — MIT, part of `@duckdb/duckdb-wasm`.',
  '- **Cloudflare Zaraz and Google Analytics 4** — hosted services configured in',
  '  Cloudflare and governed by Cloudflare’s and Google’s terms; loaded only after',
  '  visitor consent. Not redistributed by ParquetCat.',
  '',
  '| Package | Version | Licence | Repository |',
  '|---|---|---|---|',
]
for (const entry of sorted) {
  const repository = entry.repository ? `[link](${entry.repository})` : ''
  lines.push(
    `| ${entry.name.replace(/\|/g, '\\|')} | ${entry.version} | ${entry.license ?? 'See package'} | ${repository} |`,
  )
}
lines.push(
  '',
  'Full licence texts are distributed with the installed packages in `node_modules`.',
  'The repository lockfile identifies exact resolved versions. If a package is not',
  'listed here, consult its package metadata and the lockfile.',
  '',
)

await writeFile(join(root, 'THIRD_PARTY_NOTICES.md'), lines.join('\n'))
console.log(`Wrote THIRD_PARTY_NOTICES.md with ${sorted.length} packages.`)
