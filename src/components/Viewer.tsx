import {
  Component,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ErrorInfo,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { isTabularInfo, type AnyDatasetInfo, type DatasetSession } from '../dataset/types.js'
import { googleAuth } from '../auth/instance.js'
import { useAuthSnapshot } from '../auth/useAuth.js'
import { formatBytes, formatCount } from '../utils/format.js'
import { errorMessage } from '../utils/errors.js'
import { OverviewPanel } from './OverviewPanel.js'
import { DataPanel } from './DataPanel.js'
import { SchemaPanel } from './SchemaPanel.js'
import { SqlPanel } from './SqlPanel.js'
import { DiagnosticsPanel } from './DiagnosticsPanel.js'
import { ThemeToggle } from './ThemeToggle.js'
import {
  ActivityIcon,
  AlertIcon,
  CatMark,
  CloseIcon,
  DatabaseIcon,
  QueryIcon,
  SchemaIcon,
  TableIcon,
} from './Icons.js'

type TabId = 'overview' | 'data' | 'schema' | 'sql' | 'diagnostics'

const TABS: Array<{
  id: TabId
  label: string
  icon: (props: { width?: number; height?: number }) => ReactNode
}> = [
  { id: 'overview', label: 'Overview', icon: props => <DatabaseIcon {...props} /> },
  { id: 'data', label: 'Data', icon: props => <TableIcon {...props} /> },
  { id: 'schema', label: 'Schema', icon: props => <SchemaIcon {...props} /> },
  { id: 'sql', label: 'SQL', icon: props => <QueryIcon {...props} /> },
  { id: 'diagnostics', label: 'Diagnostics', icon: props => <ActivityIcon {...props} /> },
]

export function Viewer({ session, onClose }: { session: DatasetSession; onClose: () => void }) {
  const auth = useAuthSnapshot()
  const [tab, setTab] = useState<TabId>('overview')
  const [visited, setVisited] = useState<Set<TabId>>(() => new Set(['overview']))
  const [reconnecting, setReconnecting] = useState(false)
  const [reconnectError, setReconnectError] = useState<string | null>(null)
  const [justReconnected, setJustReconnected] = useState(false)
  const [info, setInfo] = useState<AnyDatasetInfo>(() => session.openResult.metadata)
  const [switchingTable, setSwitchingTable] = useState(false)
  const [tableError, setTableError] = useState<string | null>(null)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const panelsRef = useRef<HTMLDivElement>(null)
  const tabular = isTabularInfo(info) ? info : null
  const activeTableId = tabular?.activeTable?.id ?? null
  const rowGroupCount = isTabularInfo(info) ? null : info.numRowGroups

  useEffect(() => {
    setInfo(session.openResult.metadata)
    setTableError(null)
    setSwitchingTable(false)
  }, [session])

  const selectTable = async (tableId: string) => {
    if (!session.selectTable || switchingTable) return
    setSwitchingTable(true)
    setTableError(null)
    try {
      const next = await session.selectTable(tableId)
      setInfo(next)
      setVisited(current => new Set(current).add('overview'))
    } catch (error) {
      setTableError(errorMessage(error))
    } finally {
      setSwitchingTable(false)
    }
  }

  const onAuthRequired = useCallback(() => {
    googleAuth.markExpired()
  }, [])

  const reconnect = useCallback(async () => {
    setReconnecting(true)
    setReconnectError(null)
    try {
      await googleAuth.connect()
      setJustReconnected(true)
    } catch (error) {
      setReconnectError(errorMessage(error))
    } finally {
      setReconnecting(false)
    }
  }, [])

  useEffect(() => {
    if (auth.status === 'connected' && justReconnected) {
      const timer = setTimeout(() => setJustReconnected(false), 8000)
      return () => clearTimeout(timer)
    }
  }, [auth.status, justReconnected])

  const needsAuth = session.kind === 'drive' && auth.status !== 'connected'
  const selectTab = (next: TabId) => {
    setTab(next)
    setVisited(current => new Set(current).add(next))
    panelsRef.current?.scrollTo({ top: 0 })
  }

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'].includes(event.key)) {
      return
    }
    event.preventDefault()
    let nextIndex = index
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + TABS.length) % TABS.length
    } else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = TABS.length - 1
    const next = TABS[nextIndex]
    if (next) {
      selectTab(next.id)
      tabRefs.current[nextIndex]?.focus()
    }
  }

  const sourceLabel = session.kind === 'drive' ? 'Google Drive' : 'Local file'

  return (
    <div className="viewer">
      <header className="viewer-header">
        <button type="button" className="brand brand-button" onClick={onClose} aria-label="ParquetCat: close file and return home">
          <CatMark className="brand-mark" />
          <span className="brand-name">ParquetCat</span>
        </button>
        <div className="viewer-file-title">
          <span className="viewer-file-name" title={info.fileSize.toString()}>
            {session.fileName}
          </span>
          <span className={`source-badge source-${session.kind}`}>{sourceLabel}</span>
        </div>
        <div className="viewer-header-actions">
          <ThemeToggle />
          <button type="button" className="button button-secondary" onClick={onClose}>
            <CloseIcon width={15} height={15} /> Close
          </button>
        </div>
      </header>

      <div className="viewer-layout">
        <aside className="viewer-sidebar">
          <div className="file-card">
            <span className="file-card-label">Open dataset</span>
            <strong className="file-card-name" title={session.fileName}>
              {session.fileName}
            </strong>
            <dl className="file-facts">
              <div>
                <dt>Size</dt>
                <dd>{formatBytes(info.fileSize)}</dd>
              </div>
              <div>
                <dt>Rows</dt>
                <dd>
                  {tabular && !tabular.rowCountKnown
                    ? `${formatCount(info.numRows)}+`
                    : formatCount(info.numRows)}
                </dd>
              </div>
              <div>
                <dt>Columns</dt>
                <dd>{formatCount(info.topLevelColumnCount)}</dd>
              </div>
              {tabular ? (
                <div>
                  <dt>
                    {tabular.format === 'xlsx'
                      ? 'Sheets'
                      : tabular.format === 'sqlite' || tabular.format === 'duckdb'
                        ? 'Tables'
                        : 'Format'}
                  </dt>
                  <dd>
                    {tabular.format === 'xlsx' || tabular.format === 'sqlite' || tabular.format === 'duckdb'
                      ? formatCount(tabular.tables.length)
                      : tabular.formatLabel}
                  </dd>
                </div>
              ) : (
                <div>
                  <dt>Row groups</dt>
                  <dd>{formatCount(rowGroupCount ?? 0)}</dd>
                </div>
              )}
            </dl>
          </div>

          {tabular && tabular.tables.length > 1 && session.selectTable && (
            <label className="table-picker">
              <span>{tabular.format === 'xlsx' ? 'Worksheet' : 'Table'}</span>
              <select
                value={activeTableId ?? ''}
                onChange={event => void selectTable(event.target.value)}
                disabled={switchingTable}
                aria-label={tabular.format === 'xlsx' ? 'Choose worksheet' : 'Choose table'}
              >
                {tabular.tables.map(table => (
                  <option key={table.id} value={table.id}>
                    {table.label}
                    {table.kind === 'view' ? ' (view)' : ''}
                  </option>
                ))}
              </select>
              {switchingTable && <span className="small muted">Loading table…</span>}
              {tableError && <span className="inline-error small">{tableError}</span>}
            </label>
          )}

          <nav className="tab-list" role="tablist" aria-orientation="vertical" aria-label="Dataset sections">
            {TABS.map((entry, index) => (
              <button
                key={entry.id}
                ref={element => {
                  tabRefs.current[index] = element
                }}
                type="button"
                role="tab"
                id={`tab-${entry.id}`}
                aria-selected={tab === entry.id}
                aria-controls={`panel-${entry.id}`}
                tabIndex={tab === entry.id ? 0 : -1}
                className={`tab-button${tab === entry.id ? ' is-active' : ''}`}
                onClick={() => selectTab(entry.id)}
                onKeyDown={event => onTabKeyDown(event, index)}
              >
                {entry.icon({ width: 17, height: 17 })}
                {entry.label}
              </button>
            ))}
          </nav>

          <p className="sidebar-privacy small muted">
            All parsing, previews and SQL run in this browser tab. No dataset bytes are sent to
            ParquetCat’s hosting server.
          </p>
        </aside>

        <main ref={panelsRef} className="viewer-main">
          {needsAuth && (
            <div className="notice notice-warning auth-banner" role="status" aria-live="polite">
              <AlertIcon />
              <div className="auth-banner-body">
                <strong>
                  {auth.status === 'expired'
                    ? 'Google Drive access expired'
                    : auth.status === 'connecting'
                      ? 'Connecting to Google Drive…'
                      : 'Google Drive connection required'}
                </strong>
                <p>
                  {auth.status === 'connecting'
                    ? 'Complete the Google sign-in window. This tab will keep the open file and parsed metadata.'
                    : 'Reconnect to continue reading ranges. Your open file and parsed metadata are kept in memory.'}
                </p>
                {reconnectError && <p className="inline-error">{reconnectError}</p>}
                {auth.error && auth.status === 'error' && <p className="inline-error">{auth.error}</p>}
              </div>
              {auth.status !== 'connecting' && (
                <button
                  type="button"
                  className="button button-primary"
                  onClick={() => void reconnect()}
                  disabled={reconnecting}
                >
                  {reconnecting ? 'Connecting…' : 'Reconnect Google Drive'}
                </button>
              )}
            </div>
          )}

          {justReconnected && (
            <div className="notice notice-success auth-banner" role="status">
              <span aria-hidden="true">✓</span>
              <div>
                <strong>Drive access renewed</strong>
                <p>Retry any read or query that failed while the token was expired.</p>
              </div>
              <button type="button" className="link-button" onClick={() => setJustReconnected(false)}>
                Dismiss
              </button>
            </div>
          )}

          <PanelErrorBoundary resetKey={`${session.fileName}-${activeTableId ?? 'base'}-${tab}`}>
            <div
              id="panel-overview"
              role="tabpanel"
              aria-labelledby="tab-overview"
              hidden={tab !== 'overview'}
            >
              <OverviewPanel info={info} sourceKind={session.kind} />
            </div>
            <div
              id="panel-data"
              role="tabpanel"
              aria-labelledby="tab-data"
              hidden={tab !== 'data'}
            >
              {visited.has('data') && (
                <DataPanel
                  key={`${session.fileName}:${activeTableId ?? 'base'}`}
                  session={session}
                  info={info}
                  authConnected={session.kind === 'local' || auth.status === 'connected'}
                  onAuthRequired={onAuthRequired}
                  onReconnect={() => void reconnect()}
                />
              )}
            </div>
            <div
              id="panel-schema"
              role="tabpanel"
              aria-labelledby="tab-schema"
              hidden={tab !== 'schema'}
            >
              {visited.has('schema') && <SchemaPanel info={info} />}
            </div>
            <div
              id="panel-sql"
              role="tabpanel"
              aria-labelledby="tab-sql"
              hidden={tab !== 'sql'}
            >
              {visited.has('sql') && (
                <SqlPanel
                  session={session}
                  authConnected={session.kind === 'local' || auth.status === 'connected'}
                  onAuthRequired={onAuthRequired}
                  onReconnect={() => void reconnect()}
                />
              )}
            </div>
            <div
              id="panel-diagnostics"
              role="tabpanel"
              aria-labelledby="tab-diagnostics"
              hidden={tab !== 'diagnostics'}
            >
              {visited.has('diagnostics') && (
                <DiagnosticsPanel
                  diagnostics={session.diagnostics}
                  sourceKind={session.kind}
                  fileName={session.fileName}
                  info={info}
                />
              )}
            </div>
          </PanelErrorBoundary>
        </main>
      </div>
    </div>
  )
}

interface BoundaryState {
  error: Error | null
}

class PanelErrorBoundary extends Component<{ children: ReactNode; resetKey: string }, BoundaryState> {
  override state: BoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error }
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Intentionally no console logging: rendered cells can contain sensitive data.
  }

  override componentDidUpdate(previous: Readonly<{ children: ReactNode; resetKey: string }>): void {
    if (previous.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null })
    }
  }

  override render() {
    if (this.state.error) {
      return (
        <div className="notice notice-error">
          <AlertIcon />
          <div>
            <strong>This panel could not be rendered</strong>
            <p>{this.state.error.message}</p>
            <button type="button" className="button button-secondary" onClick={() => this.setState({ error: null })}>
              Try again
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
