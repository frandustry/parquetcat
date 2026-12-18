/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_GOOGLE_CLIENT_ID?: string
  readonly VITE_REPOSITORY_URL?: string
  readonly VITE_SITE_URL?: string
  readonly VITE_SUPPORT_EMAIL?: string
  readonly VITE_CACHE_MIB?: string
  readonly VITE_READ_AHEAD_KIB?: string
  readonly VITE_MAX_CONCURRENT_REQUESTS?: string
  readonly VITE_DRIVE_SQL_SNAPSHOT_MIB?: string
  readonly VITE_SQLITE_SNAPSHOT_MIB?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare module '*.wasm?url' {
  const url: string
  export default url
}
