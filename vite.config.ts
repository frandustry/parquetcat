import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vitest/config'

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' https://accounts.google.com/gsi/client",
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self' https://accounts.google.com/gsi/ https://www.googleapis.com https://oauth2.googleapis.com",
  "frame-src https://accounts.google.com/gsi/",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "upgrade-insecure-requests",
].join('; ')

/**
 * The production CSP is injected at build time so that Vite's development
 * server (which needs websockets and inline refresh code) keeps working.
 * Cloudflare Pages serves the same policy from public/_headers.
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
  plugins: [react(), productionCsp()],
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    sourcemap: true,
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
