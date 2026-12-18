import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { googleAuth } from '../auth/instance.js'
import { useAuthSnapshot } from '../auth/useAuth.js'
import { parseDriveOpenState, OpenStateError, type DriveOpenState } from '../auth/openState.js'
import { claimDriveUser } from '../auth/driveContext.js'
import { useDriveDataset } from '../hooks/useDriveDataset.js'
import { Link, useRouter } from '../router.js'
import { Viewer } from '../components/Viewer.js'
import { SiteFooter, SiteHeader } from '../components/SiteChrome.js'
import { AlertIcon, CloudIcon, FolderIcon, RefreshIcon } from '../components/Icons.js'
import { config } from '../config.js'
import { errorMessage } from '../utils/errors.js'
import { formatBytes } from '../utils/format.js'
import { detectFormatFromDriveMetadata, formatLabel } from '../formats.js'

type Parsed =
  | { ok: true; state: DriveOpenState }
  | { ok: false; message: string }

export function OpenPage() {
  const { location, navigate } = useRouter()
  const auth = useAuthSnapshot()
  const parsed = useMemo<Parsed>(() => {
    try {
      return { ok: true, state: parseDriveOpenState(location.search) }
    } catch (error) {
      return {
        ok: false,
        message:
          error instanceof OpenStateError
            ? error.message
            : 'The Google Drive launch request could not be read.',
      }
    }
  }, [location.search])
  const [activeIndex, setActiveIndex] = useState(0)
  const [everConnected, setEverConnected] = useState(auth.status === 'connected')
  const [connectError, setConnectError] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [names, setNames] = useState<Record<string, string>>({})
  const [accountChanged, setAccountChanged] = useState(false)
  const [sessionEpoch, setSessionEpoch] = useState(0)

  useEffect(() => {
    if (auth.status === 'connected') setEverConnected(true)
  }, [auth.status])

  useEffect(() => {
    if (!parsed.ok) return
    const claim = claimDriveUser(parsed.state.userId)
    if (claim.changed) {
      setAccountChanged(true)
      setNames({})
      setSessionEpoch(value => value + 1)
      void googleAuth.disconnect()
    }
  }, [parsed])

  const connect = async () => {
    setConnecting(true)
    setConnectError(null)
    try {
      await googleAuth.connect()
    } catch (error) {
      setConnectError(errorMessage(error))
    } finally {
      setConnecting(false)
    }
  }

  const getAccessToken = useCallback(() => googleAuth.getAccessToken(), [])
  const onAuthExpired = useCallback(() => googleAuth.markExpired(), [])
  const activeId = parsed.ok ? (parsed.state.ids[activeIndex] ?? parsed.state.ids[0] ?? null) : null
  const handleLoaded = useCallback(
    (name: string) => {
      if (!activeId) return
      setNames(current =>
        current[activeId] === name ? current : { ...current, [activeId]: name },
      )
    },
    [activeId],
  )

  if (!parsed.ok) {
    return (
      <StateLayout>
        <p className="eyebrow">Google Drive launch</p>
        <h1>This link cannot be opened</h1>
        <div className="notice notice-error">
          <AlertIcon />
          <p>{parsed.message}</p>
        </div>
        <p className="muted">
          Open a supported Parquet, CSV, TSV, JSON, NDJSON, Excel, SQLite or DuckDB file from Google
          Drive using Open with → ParquetCat, or open a local file.
        </p>
        <div className="state-actions">
          <Link href="/" className="button button-primary">
            <FolderIcon width={16} height={16} /> Open a local file
          </Link>
          <a
            className="button button-secondary"
            href={`${config.repositoryUrl}/blob/main/docs/google-drive-setup.md`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Drive setup documentation
          </a>
        </div>
      </StateLayout>
    )
  }

  const resourceKey = activeId ? parsed.state.resourceKeys[activeId] : undefined

  if (!everConnected) {
    return (
      <div className="open-page">
        <SiteHeader />
        <main className="open-main" id="main">
          <section className="open-card">
            <div className="open-card-icon">
              <CloudIcon width={30} height={30} />
            </div>
            <p className="eyebrow">Google Drive · Open with</p>
            <h1>Connect Google Drive to read this file</h1>
            <p className="muted">
              Google Drive sent {parsed.state.ids.length} file
              {parsed.state.ids.length === 1 ? '' : 's'} to ParquetCat. ParquetCat requests the{' '}
              <code>drive.file</code> scope to read files opened with this app and{' '}
              <code>drive.install</code> to appear in Google Drive’s Open with menu. It never
              requests full Drive access and never modifies files.
            </p>

            {!auth.hasClientId && (
              <div className="notice notice-warning">
                <AlertIcon />
                <div>
                  <strong>Google OAuth is not configured</strong>
                  <p>
                    This deployment was built without <code>VITE_GOOGLE_CLIENT_ID</code>. Local
                    files still work. To enable Drive, follow the setup documentation and rebuild.
                  </p>
                  <a
                    className="text-link"
                    href={`${config.repositoryUrl}/blob/main/docs/google-drive-setup.md`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Read the setup guide
                  </a>
                </div>
              </div>
            )}

            {accountChanged && (
              <div className="notice notice-warning">
                <AlertIcon />
                <div>
                  <strong>Drive user changed</strong>
                  <p>
                    The launch request belongs to a different Drive user than the previous session
                    in this tab. The previous in-memory authorization was ended. Reconnect to
                    continue.
                  </p>
                </div>
              </div>
            )}

            {connectError && (
              <div className="notice notice-error">
                <AlertIcon />
                <p>{connectError}</p>
              </div>
            )}
            {auth.error && !connectError && (
              <div className="notice notice-error">
                <AlertIcon />
                <p>{auth.error}</p>
              </div>
            )}

            <div className="open-actions">
              <button
                type="button"
                className="button button-primary button-large"
                onClick={() => void connect()}
                disabled={connecting || auth.status === 'connecting' || !auth.hasClientId}
              >
                {connecting || auth.status === 'connecting'
                  ? 'Connecting…'
                  : auth.status === 'expired' || auth.status === 'error'
                    ? 'Reconnect Google Drive'
                    : 'Connect Google Drive'}
              </button>
              <Link href="/" className="button button-quiet">
                Open a local file instead
              </Link>
            </div>

            <dl className="security-facts">
              <div>
                <dt>Scopes</dt>
                <dd>
                  <code>drive.file</code>, <code>drive.install</code>
                </dd>
              </div>
              <div>
                <dt>Access</dt>
                <dd>Read-only</dd>
              </div>
              <div>
                <dt>Token storage</dt>
                <dd>Memory only</dd>
              </div>
              <div>
                <dt>Drive calls</dt>
                <dd>Browser → Google</dd>
              </div>
            </dl>
          </section>
        </main>
        <SiteFooter />
      </div>
    )
  }

  return (
    <div className="drive-page">
      {parsed.state.ids.length > 1 && (
        <nav className="drive-file-tabs" aria-label="Selected Drive files">
          {parsed.state.ids.map((id, index) => (
            <button
              type="button"
              key={id}
              className={`drive-file-tab${activeIndex === index ? ' is-active' : ''}`}
              onClick={() => setActiveIndex(index)}
              aria-current={activeIndex === index ? 'true' : undefined}
            >
              {names[id] ?? `Drive file ${index + 1}`}
            </button>
          ))}
        </nav>
      )}
      {activeId && <DriveDatasetView
        key={`${activeId}:${resourceKey ?? ''}:${sessionEpoch}`}
        fileId={activeId}
        resourceKey={resourceKey}
        authConnected={auth.status === 'connected'}
        getAccessToken={getAccessToken}
        onAuthExpired={onAuthExpired}
        onReconnect={() => void connect()}
        reconnecting={connecting}
        onClose={() => navigate('/')}
        onLoaded={handleLoaded}
      />}
    </div>
  )
}

function DriveDatasetView({
  fileId,
  resourceKey,
  authConnected,
  getAccessToken,
  onAuthExpired,
  onReconnect,
  reconnecting,
  onClose,
  onLoaded,
}: {
  fileId: string
  resourceKey: string | undefined
  authConnected: boolean
  getAccessToken: () => string
  onAuthExpired: () => void
  onReconnect: () => void
  reconnecting: boolean
  onClose: () => void
  onLoaded: (name: string) => void
}) {
  const [snapshotConsent, setSnapshotConsent] = useState(false)
  const dataset = useDriveDataset({
    fileId,
    resourceKey,
    enabled: authConnected,
    allowTabularSnapshot: snapshotConsent,
    getAccessToken,
    onAuthExpired,
  })

  useEffect(() => {
    if (dataset.status === 'ready' && dataset.session) onLoaded(dataset.session.fileName)
  }, [dataset.session, dataset.status, onLoaded])

  if (dataset.status === 'ready' && dataset.session) {
    return <Viewer session={dataset.session} onClose={onClose} />
  }

  if (dataset.status === 'consent' && dataset.metadata) {
    const format = detectFormatFromDriveMetadata(
      dataset.metadata.name,
      dataset.metadata.mimeType,
    )
    const label = format ? formatLabel(format) : 'This'
    const limit = config.limits.driveTabularSnapshotBytes
    const tooLarge = dataset.metadata.size > limit
    return (
      <StateLayout hideFooter>
        <p className="eyebrow">Google Drive · {label}</p>
        <h1>Download this {label} file to open it</h1>
        <p className="muted">
          {dataset.metadata.name} is {formatBytes(dataset.metadata.size)}. Byte-range previews are
          available for Parquet, CSV, TSV, JSON and NDJSON files. This {label} file requires a full
          download into this tab’s memory for local processing. No dataset bytes are uploaded.
        </p>
        {tooLarge ? (
          <div className="notice notice-error">
            <AlertIcon />
            <div>
              <strong>This file is above the browser snapshot limit</strong>
              <p>
                Non-Parquet Google Drive files are limited to {formatBytes(limit)}. Download the
                file and open it locally instead, or use a smaller file.
              </p>
            </div>
          </div>
        ) : (
          <div className="notice notice-info">
            <AlertIcon />
            <div>
              <strong>Explicit full download</strong>
              <p>
                Opening this {label} file downloads {formatBytes(dataset.metadata.size)} from Google
                Drive into this tab’s memory. The cap is {formatBytes(limit)}.
              </p>
            </div>
          </div>
        )}
        <div className="state-actions">
          <button
            type="button"
            className="button button-primary"
            disabled={!authConnected || tooLarge || reconnecting}
            onClick={() => setSnapshotConsent(true)}
          >
            Download and open in this tab
          </button>
          {!authConnected && (
            <button
              type="button"
              className="button button-secondary"
              onClick={onReconnect}
              disabled={reconnecting}
            >
              {reconnecting ? 'Connecting…' : 'Reconnect Google Drive'}
            </button>
          )}
          <button type="button" className="button button-quiet" onClick={onClose}>
            Cancel
          </button>
        </div>
      </StateLayout>
    )
  }

  if (dataset.status === 'loading') {
    return (
      <StateLayout hideFooter>
        <p className="eyebrow">Google Drive</p>
        <h1>{snapshotConsent ? 'Downloading the full file…' : 'Opening the file…'}</h1>
        <p className="muted">
          {snapshotConsent
            ? 'ParquetCat is downloading this file directly from Google Drive into this tab’s memory.'
            : 'ParquetCat calls Google Drive directly. Parquet and text previews use byte-range requests; metadata is checked before data is read.'}
        </p>
        <div className="state-loading">
          <span className="spinner" />{' '}
          {snapshotConsent ? 'Downloading Drive file' : 'Reading Drive metadata and preview'}
        </div>
        <button type="button" className="button button-secondary" onClick={onClose}>
          Close
        </button>
      </StateLayout>
    )
  }

  if (dataset.status === 'needs-auth') {
    return (
      <StateLayout hideFooter>
        <p className="eyebrow">Google Drive</p>
        <h1>{authConnected ? 'Preparing the file…' : 'Reconnect Google Drive'}</h1>
        <p className="muted">
          The Drive file and any parsed metadata are kept. Reconnect to continue reading this file.
        </p>
        {dataset.error && <p className="inline-error">{dataset.error}</p>}
        <div className="state-actions">
          <button
            type="button"
            className="button button-primary"
            onClick={onReconnect}
            disabled={reconnecting}
          >
            {reconnecting ? 'Connecting…' : 'Reconnect Google Drive'}
          </button>
          <button type="button" className="button button-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </StateLayout>
    )
  }

  if (dataset.status === 'error' && dataset.error) {
    return (
      <StateLayout hideFooter>
        <p className="eyebrow">Google Drive</p>
        <h1>This file could not be opened</h1>
        <div className="notice notice-error">
          <AlertIcon />
          <p>{dataset.error}</p>
        </div>
        <div className="state-actions">
          <button type="button" className="button button-secondary" onClick={dataset.retry}>
            <RefreshIcon width={15} height={15} /> Try again
          </button>
          <button type="button" className="button button-secondary" onClick={onReconnect}>
            Reconnect Drive
          </button>
          <button type="button" className="button button-quiet" onClick={onClose}>
            Close
          </button>
        </div>
      </StateLayout>
    )
  }

  return (
    <StateLayout hideFooter>
      <p className="eyebrow">Google Drive</p>
      <h1>Waiting for authorization…</h1>
      <button type="button" className="button button-primary" onClick={onReconnect}>
        Connect Google Drive
      </button>
    </StateLayout>
  )
}

function StateLayout({ children, hideFooter = false }: { children: ReactNode; hideFooter?: boolean }) {
  return (
    <div className="state-page">
      <SiteHeader />
      <main className="state-main" id="main">
        {children}
      </main>
      {!hideFooter && <SiteFooter />}
    </div>
  )
}
