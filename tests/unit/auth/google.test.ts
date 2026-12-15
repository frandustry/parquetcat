import { describe, expect, it, vi } from 'vitest'
import {
  DRIVE_FILE_SCOPE,
  DRIVE_INSTALL_SCOPE,
  DRIVE_SCOPE,
  GoogleAuth,
  type GoogleOAuthApi,
} from '../../../src/auth/google.js'

interface FakeClient {
  requestAccessToken: ReturnType<typeof vi.fn>
}

function fakeGis(response: Record<string, unknown> = {}): {
  gis: GoogleOAuthApi
  clients: FakeClient[]
  requestedScopes: string[]
  revoked: string[]
} {
  const clients: FakeClient[] = []
  const requestedScopes: string[] = []
  const revoked: string[] = []
  const gis: GoogleOAuthApi = {
    initTokenClient: config => {
      requestedScopes.push(config.scope)
      const client: FakeClient = {
        requestAccessToken: vi.fn(() => {
          config.callback({
            access_token: 'fake-access-token-value',
            expires_in: 3600,
            scope: DRIVE_SCOPE,
            ...response,
          })
        }),
      }
      clients.push(client)
      return client as unknown as ReturnType<GoogleOAuthApi['initTokenClient']>
    },
    hasGrantedAllScopes: (_response, ...scopes) =>
      scopes.every(scope => scope === DRIVE_FILE_SCOPE || scope === DRIVE_INSTALL_SCOPE),
    revoke: (token, callback) => {
      revoked.push(token)
      callback({ successful: true })
    },
  }
  return { gis, clients, requestedScopes, revoked }
}

describe('GoogleAuth', () => {
  it('keeps the token out of snapshots and returns it from memory', async () => {
    const { gis, requestedScopes } = fakeGis()
    const auth = new GoogleAuth({ clientId: 'client.apps.googleusercontent.com', loadGis: async () => gis })
    await auth.connect()
    expect(requestedScopes).toEqual([`${DRIVE_FILE_SCOPE} ${DRIVE_INSTALL_SCOPE}`])
    expect(auth.getSnapshot().status).toBe('connected')
    expect(JSON.stringify(auth.getSnapshot())).not.toContain('fake-access-token')
    expect(auth.getAccessToken()).toBe('fake-access-token-value')
  })

  it('expires tokens and requires a new user-driven connect', async () => {
    let now = 1_000_000
    const { gis } = fakeGis()
    const auth = new GoogleAuth({
      clientId: 'client.apps.googleusercontent.com',
      loadGis: async () => gis,
      now: () => now,
    })
    await auth.connect()
    now += 3_600_001
    expect(() => auth.getAccessToken()).toThrow(/authorization is required/i)
    expect(auth.getSnapshot().status).toBe('expired')
  })

  it('rejects when required Drive scopes are not granted', async () => {
    const gis = fakeGis().gis
    gis.hasGrantedAllScopes = () => false
    const auth = new GoogleAuth({ clientId: 'client', loadGis: async () => gis })
    await expect(auth.connect()).rejects.toThrow(/Drive access was not granted/i)
    expect(auth.getSnapshot().status).toBe('error')
  })

  it('rejects when drive.install is missing', async () => {
    const gis = fakeGis().gis
    gis.hasGrantedAllScopes = (_response, ...scopes) =>
      scopes.every(scope => scope === DRIVE_FILE_SCOPE)
    const auth = new GoogleAuth({ clientId: 'client', loadGis: async () => gis })
    await expect(auth.connect()).rejects.toThrow(/drive\.install/i)
    expect(auth.getSnapshot().status).toBe('error')
  })

  it('refuses to connect without a client id', async () => {
    const auth = new GoogleAuth({ clientId: '', loadGis: async () => fakeGis().gis })
    await expect(auth.connect()).rejects.toThrow(/not configured/i)
    expect(auth.getSnapshot().hasClientId).toBe(false)
    expect(auth.getSnapshot().status).toBe('error')
  })

  it('times out when the consent window never calls back, then can reconnect', async () => {
    const clients: FakeClient[] = []
    const gis: GoogleOAuthApi = {
      initTokenClient: () => {
        const client: FakeClient = { requestAccessToken: vi.fn() }
        clients.push(client)
        return client as unknown as ReturnType<GoogleOAuthApi['initTokenClient']>
      },
      hasGrantedAllScopes: () => true,
    }
    const auth = new GoogleAuth({
      clientId: 'client',
      loadGis: async () => gis,
      timeoutMs: 20,
    })
    await expect(auth.connect()).rejects.toThrow(/closed or did not respond/i)
    expect(auth.getSnapshot().status).toBe('error')
    expect(auth.getSnapshot()).not.toHaveProperty('token')
    expect(clients).toHaveLength(1)
    expect(clients[0]?.requestAccessToken).toHaveBeenCalled()
  })

  it('clears and revokes on disconnect', async () => {
    const { gis, revoked } = fakeGis()
    const auth = new GoogleAuth({ clientId: 'client', loadGis: async () => gis })
    await auth.connect()
    expect(auth.getAccessToken()).toBeTruthy()
    await auth.disconnect()
    expect(() => auth.getAccessToken()).toThrow()
    expect(auth.getSnapshot().status).toBe('idle')
    expect(revoked).toEqual(['fake-access-token-value'])
  })

  it('shares a pending connect attempt', async () => {
    let callback: ((response: Record<string, unknown>) => void) | null = null
    const gis: GoogleOAuthApi = {
      initTokenClient: config => {
        callback = config.callback as (response: Record<string, unknown>) => void
        return { requestAccessToken: vi.fn() }
      },
      hasGrantedAllScopes: () => true,
    }
    const auth = new GoogleAuth({ clientId: 'client', loadGis: async () => gis })
    const first = auth.connect()
    const second = auth.connect()
    await vi.waitFor(() => expect(callback).not.toBeNull())
    callback!({
      access_token: 'token-value-long-enough',
      expires_in: 3600,
      scope: DRIVE_SCOPE,
    })
    await Promise.all([first, second])
    expect(auth.getSnapshot().status).toBe('connected')
  })
})
