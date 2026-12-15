export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file'
export const DRIVE_INSTALL_SCOPE = 'https://www.googleapis.com/auth/drive.install'
export const DRIVE_SCOPES = [DRIVE_FILE_SCOPE, DRIVE_INSTALL_SCOPE] as const
export const DRIVE_SCOPE = DRIVE_SCOPES.join(' ')
export const GOOGLE_IDENTITY_SCRIPT = 'https://accounts.google.com/gsi/client'

export type AuthStatus = 'idle' | 'connecting' | 'connected' | 'expired' | 'error'

export interface AuthSnapshot {
  status: AuthStatus
  error: string | null
  hasClientId: boolean
}

interface GoogleTokenResponse {
  access_token?: string
  expires_in?: number | string
  scope?: string
  error?: string
  error_description?: string
}

interface GoogleTokenClient {
  requestAccessToken: (overrides?: { prompt?: string }) => void
}

export interface GoogleOAuthApi {
  initTokenClient: (config: {
    client_id: string
    scope: string
    callback: (response: GoogleTokenResponse) => void
    error_callback?: (error: { type?: string; message?: string }) => void
  }) => GoogleTokenClient
  hasGrantedAllScopes?: (response: GoogleTokenResponse, ...scopes: string[]) => boolean
  revoke?: (token: string, callback: (done: { successful?: boolean }) => void) => void
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: GoogleOAuthApi
      }
    }
  }
}

export class AuthError extends Error {
  readonly code = 'auth-required'

  constructor(message: string) {
    super(message)
    this.name = 'AuthError'
  }
}

let cachedScriptPromise: Promise<GoogleOAuthApi> | null = null

/**
 * Load GIS from Google's required origin. No credentials are involved, and the
 * script is only loaded after a user asks to connect Drive.
 */
export function loadGoogleIdentityServices(): Promise<GoogleOAuthApi> {
  if (typeof document === 'undefined') {
    return Promise.reject(new AuthError('Google sign-in requires a browser.'))
  }
  const existing = window.google?.accounts?.oauth2
  if (existing) return Promise.resolve(existing)
  if (cachedScriptPromise) return cachedScriptPromise

  cachedScriptPromise = new Promise<GoogleOAuthApi>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = GOOGLE_IDENTITY_SCRIPT
    script.async = true
    script.defer = true
    script.onload = () => {
      const api = window.google?.accounts?.oauth2
      if (api) {
        resolve(api)
      } else {
        cachedScriptPromise = null
        reject(new AuthError('Google Identity Services loaded without the expected API.'))
      }
    }
    script.onerror = () => {
      cachedScriptPromise = null
      reject(new AuthError('Google Identity Services could not be loaded. Check your connection.'))
    }
    document.head.appendChild(script)
  })
  return cachedScriptPromise
}

export interface GoogleAuthOptions {
  clientId: string
  loadGis?: () => Promise<GoogleOAuthApi>
  now?: () => number
  timeoutMs?: number
}

/**
 * Google Identity Services token client. The access token is held in a private
 * field only: it is never put in React snapshots, storage, URLs or logs.
 */
export class GoogleAuth {
  private readonly clientId: string
  private readonly loadGis: () => Promise<GoogleOAuthApi>
  private readonly now: () => number
  private readonly timeoutMs: number
  private token: string | null = null
  private expiresAt = 0
  private gis: GoogleOAuthApi | null = null
  private tokenClient: GoogleTokenClient | null = null
  private connectPromise: Promise<void> | null = null
  private attempt = 0
  private listeners = new Set<() => void>()
  private snapshot: AuthSnapshot

  constructor(options: GoogleAuthOptions) {
    this.clientId = options.clientId.trim()
    this.loadGis = options.loadGis ?? loadGoogleIdentityServices
    this.now = options.now ?? (() => Date.now())
    this.timeoutMs = options.timeoutMs ?? 120_000
    this.snapshot = {
      status: 'idle',
      error: null,
      hasClientId: this.clientId.length > 0,
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): AuthSnapshot => this.snapshot

  getAccessToken = (): string => {
    if (!this.token || this.now() >= this.expiresAt) {
      if (this.snapshot.status === 'connected') this.markExpired()
      throw new AuthError('Google Drive authorization is required.')
    }
    return this.token
  }

  hasValidToken(): boolean {
    return this.token !== null && this.now() < this.expiresAt
  }

  async connect(): Promise<void> {
    if (this.hasValidToken()) return
    if (!this.clientId) {
      this.setSnapshot('error', 'Google Drive is not configured. Set VITE_GOOGLE_CLIENT_ID and rebuild.')
      throw new AuthError('Google Drive is not configured.')
    }
    if (this.connectPromise) return this.connectPromise

    const attempt = ++this.attempt
    this.setSnapshot('connecting', null)

    let resolveConnect!: () => void
    let rejectConnect!: (error: Error) => void
    const promise = new Promise<void>((resolve, reject) => {
      resolveConnect = resolve
      rejectConnect = reject
    })
    this.connectPromise = promise

    let settled = false
    const timeout = setTimeout(() => {
      finish(
        new AuthError(
          'The Google sign-in window closed or did not respond. Try connecting again.',
        ),
      )
    }, this.timeoutMs)

    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      if (this.connectPromise === promise) this.connectPromise = null
      if (error) {
        if (attempt === this.attempt) {
          this.tokenClient = null
          this.setSnapshot('error', error.message)
        }
        rejectConnect(error)
      } else {
        resolveConnect()
      }
    }

    void (async () => {
      try {
        const gis = this.gis ?? (await this.loadGis())
        this.gis = gis
        if (attempt !== this.attempt) {
          finish(new AuthError('This Google sign-in attempt was superseded. Try again.'))
          return
        }
        if (!this.tokenClient) {
          this.tokenClient = gis.initTokenClient({
            client_id: this.clientId,
            scope: DRIVE_SCOPE,
            callback: response => {
              if (settled || attempt !== this.attempt) return
              if (response.error || !response.access_token) {
                finish(
                  new AuthError(
                    response.error_description ||
                      'Google Drive access was not granted. ParquetCat cannot read files without it.',
                  ),
                )
                return
              }
              if (
                gis.hasGrantedAllScopes &&
                !gis.hasGrantedAllScopes(response, ...DRIVE_SCOPES)
              ) {
                finish(
                  new AuthError(
                    'Google Drive access was not granted. ParquetCat requests drive.file and drive.install.',
                  ),
                )
                return
              }
              const expiresIn = Number(response.expires_in ?? 3600)
              const seconds = Number.isFinite(expiresIn)
                ? Math.min(86_400, Math.max(60, Math.floor(expiresIn)))
                : 3600
              this.token = response.access_token
              this.expiresAt = this.now() + seconds * 1000
              this.setSnapshot('connected', null)
              finish()
            },
            error_callback: error => {
              if (settled || attempt !== this.attempt) return
              finish(new AuthError(error.message || 'Google sign-in did not complete.'))
            },
          })
        }
        this.tokenClient.requestAccessToken()
      } catch (error) {
        finish(
          error instanceof AuthError
            ? error
            : new AuthError(
                error instanceof Error ? error.message : 'Google sign-in could not be started.',
              ),
        )
      }
    })()

    return promise
  }

  markExpired(): void {
    if (this.token === null && this.snapshot.status !== 'connected') return
    this.token = null
    this.expiresAt = 0
    this.tokenClient = null
    this.attempt += 1
    this.connectPromise = null
    this.setSnapshot('expired', 'Google Drive access expired. Reconnect to continue.')
  }

  async disconnect(): Promise<void> {
    const token = this.token
    this.token = null
    this.expiresAt = 0
    this.tokenClient = null
    this.attempt += 1
    this.connectPromise = null
    this.setSnapshot('idle', null)
    if (token && this.gis?.revoke) {
      await new Promise<void>(resolve => {
        try {
          this.gis?.revoke?.(token, () => resolve())
        } catch {
          resolve()
        }
      })
    }
  }

  private setSnapshot(status: AuthStatus, error: string | null): void {
    this.snapshot = {
      status,
      error,
      hasClientId: this.clientId.length > 0,
    }
    for (const listener of this.listeners) listener()
  }
}
