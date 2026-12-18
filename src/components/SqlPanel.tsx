import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { DatasetSession } from '../dataset/types.js'
import { DuckDbEngine } from '../engines/duckdb/engine.js'
import type { ExportFormat, SqlResult } from '../engines/sql/types.js'
import { stripFileExtension } from '../formats.js'
import type { Cell } from '../engines/parquet/types.js'
import { config } from '../config.js'
import { formatBytes, formatCount, formatDuration } from '../utils/format.js'
import { downloadBytes } from '../utils/download.js'
import { errorMessage } from '../utils/errors.js'
import {
  AlertIcon,
  CopyIcon,
  DatabaseIcon,
  DownloadIcon,
  PlayIcon,
  StopIcon,
} from './Icons.js'

const HISTORY_KEY = 'parquetcat.sql-history.v1'
const HISTORY_LIMIT = 30
const SNAPSHOT_CHUNK_BYTES = 8 * 1024 * 1024
const MAX_DISPLAY_COLUMNS = 200

interface HistoryEntry {
  sql: string
  at: string
}

function loadHistory(): HistoryEntry[] {
  try {
    const text = localStorage.getItem(HISTORY_KEY)
    if (!text) return []
    const parsed: unknown = JSON.parse(text)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (entry): entry is HistoryEntry =>
          Boolean(entry) &&
          typeof entry === 'object' &&
          typeof (entry as HistoryEntry).sql === 'string' &&
          (entry as HistoryEntry).sql.length > 0 &&
          (entry as HistoryEntry).sql.length <= 50_000 &&
          typeof (entry as HistoryEntry).at === 'string',
      )
      .slice(0, HISTORY_LIMIT)
  } catch {
    return []
  }
}

function saveHistory(entries: HistoryEntry[]): void {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(entries.slice(0, HISTORY_LIMIT)))
  } catch {
    // Query history is optional; a blocked storage area must not break SQL.
  }
}

export function SqlPanel({
  session,
  authConnected,
  onAuthRequired,
  onReconnect,
}: {
  session: DatasetSession
  authConnected: boolean
  onAuthRequired: () => void
  onReconnect: () => void
}) {
  const sharedEngine = session.sqlEngine
  const [ownEngine] = useState<DuckDbEngine | null>(() =>
    sharedEngine ? null : new DuckDbEngine(),
  )
  const engine = sharedEngine ?? ownEngine
  if (!engine) throw new Error('No SQL engine is available for this dataset.')
  const engineKind = session.sqlEngineKind ?? 'duckdb'
  const shared = sharedEngine !== null
  const [loadStatus, setLoadStatus] = useState<'idle' | 'loading' | 'ready' | 'error' | 'cancelled'>(
    shared ? 'ready' : 'idle',
  )
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadKind, setLoadKind] = useState<'local' | 'drive' | null>(null)
  const [runtimeVersion, setRuntimeVersion] = useState<string | null>(null)
  const [confirmSnapshot, setConfirmSnapshot] = useState(false)
  const [snapshotProgress, setSnapshotProgress] = useState(0)
  const [sql, setSql] = useState('SELECT * FROM dataset LIMIT 100;')
  const [rowLimit, setRowLimit] = useState(1000)
  const [queryStatus, setQueryStatus] = useState<'idle' | 'running' | 'success' | 'error' | 'cancelled'>('idle')
  const [result, setResult] = useState<SqlResult | null>(null)
  const [queryError, setQueryError] = useState<string | null>(null)
  const [lastRunSql, setLastRunSql] = useState<string | null>(null)
  const [lastRunLimit, setLastRunLimit] = useState(1000)
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory())
  const [exportStatus, setExportStatus] = useState<string | null>(null)
  const [exporting, setExporting] = useState<ExportFormat | null>(null)
  const queryAbort = useRef<AbortController | null>(null)
  const loadAbort = useRef<AbortController | null>(null)
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    return () => {
      queryAbort.current?.abort()
      loadAbort.current?.abort()
      if (ownEngine) void ownEngine.close()
    }
  }, [ownEngine])

  const driveTooLarge =
    session.kind === 'drive' && session.fileSize > config.limits.driveSqlSnapshotBytes
  const isDrive = session.kind === 'drive'
  const loaded = shared || loadStatus === 'ready'
  const effectiveLoadKind = shared ? session.kind : loadKind

  const readSnapshot = useCallback(
    async (signal: AbortSignal): Promise<Uint8Array> => {
      const bytes = new Uint8Array(session.fileSize)
      let offset = 0
      setSnapshotProgress(0)
      while (offset < bytes.byteLength) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
        const length = Math.min(SNAPSHOT_CHUNK_BYTES, bytes.byteLength - offset)
        const chunk = await session.readRaw(offset, length, signal)
        if (chunk.byteLength !== length) {
          throw new Error(`A snapshot chunk was ${chunk.byteLength} bytes instead of ${length}.`)
        }
        bytes.set(chunk, offset)
        offset += chunk.byteLength
        setSnapshotProgress(offset)
      }
      return bytes
    },
    [session],
  )

  const loadDataset = async () => {
    if (shared || loadStatus === 'loading') return
    const controller = new AbortController()
    loadAbort.current = controller
    setLoadStatus('loading')
    setLoadError(null)
    setSnapshotProgress(0)
    const startedAt = performance.now()
    if (!ownEngine) return
    try {
      await ownEngine.initialize()
      setRuntimeVersion(ownEngine.getVersion())
      if (controller.signal.aborted) {
        setLoadStatus('cancelled')
        return
      }
      if (session.kind === 'local') {
        if (!session.localFile) throw new Error('The local file handle is no longer available.')
        await ownEngine.loadLocalFile(session.localFile)
        setLoadKind('local')
        session.diagnostics.recordSnapshot({
          loaded: true,
          bytes: session.fileSize,
          durationMs: performance.now() - startedAt,
          kind: 'local',
        })
      } else {
        if (driveTooLarge) {
          throw new Error(
            `This Drive file is ${formatBytes(session.fileSize)}, above the ${formatBytes(config.limits.driveSqlSnapshotBytes)} SQL snapshot limit.`,
          )
        }
        const snapshot = await readSnapshot(controller.signal)
        if (controller.signal.aborted) {
          setLoadStatus('cancelled')
          return
        }
        if (session.sqlSnapshotOptions) {
          await ownEngine.loadTabularSnapshot(snapshot, {
            format: session.sqlSnapshotOptions.format,
            ...(session.sqlSnapshotOptions.encoding
              ? { encoding: session.sqlSnapshotOptions.encoding }
              : {}),
          })
        } else {
          await ownEngine.loadSnapshot(snapshot)
        }
        setLoadKind('drive')
        session.diagnostics.recordSnapshot({
          loaded: true,
          bytes: session.fileSize,
          durationMs: performance.now() - startedAt,
          kind: 'drive-snapshot',
        })
      }
      if (controller.signal.aborted) {
        await ownEngine.discardDataset()
        setLoadStatus('cancelled')
        return
      }
      setLoadStatus('ready')
    } catch (error) {
      if (controller.signal.aborted) {
        setLoadStatus('cancelled')
        return
      }
      if (session.isAuthError(error)) onAuthRequired()
      setLoadError(errorMessage(error))
      setLoadStatus('error')
    } finally {
      loadAbort.current = null
    }
  }

  const discardDataset = async () => {
    if (shared) return
    queryAbort.current?.abort()
    loadAbort.current?.abort()
    if (!ownEngine) return
    await ownEngine.discardDataset().catch(() => undefined)
    setLoadStatus('idle')
    setLoadKind(null)
    setResult(null)
    setQueryError(null)
    setSnapshotProgress(0)
    session.diagnostics.recordSnapshot({
      loaded: false,
      bytes: 0,
      durationMs: null,
      kind: null,
    })
  }

  const rememberQuery = (text: string) => {
    const entry: HistoryEntry = { sql: text, at: new Date().toISOString() }
    setHistory(current => {
      const next = [entry, ...current.filter(item => item.sql !== text)].slice(0, HISTORY_LIMIT)
      saveHistory(next)
      return next
    })
  }

  const runQuery = async () => {
    if (queryStatus === 'running' || !loaded) return
    const controller = new AbortController()
    queryAbort.current = controller
    setQueryStatus('running')
    setQueryError(null)
    setExportStatus(null)
    session.diagnostics.beginQuery()
    const startedAt = performance.now()
    try {
      const next = await engine.run(sql, { limit: rowLimit, signal: controller.signal })
      setResult(next)
      setLastRunSql(sql)
      setLastRunLimit(rowLimit)
      setQueryStatus('success')
      rememberQuery(sql)
      session.diagnostics.finishQuery({
        status: 'success',
        durationMs: next.durationMs,
        rows: next.rowCount,
        truncated: next.truncated,
      })
    } catch (error) {
      const durationMs = performance.now() - startedAt
      if (controller.signal.aborted || (error as { code?: string }).code === 'aborted') {
        setQueryStatus('cancelled')
        session.diagnostics.finishQuery({ status: 'cancelled', durationMs })
      } else {
        if (session.isAuthError(error)) onAuthRequired()
        setQueryError(errorMessage(error))
        setQueryStatus('error')
        session.diagnostics.finishQuery({
          status: 'error',
          durationMs,
          errorMessage: errorMessage(error),
        })
      }
    } finally {
      queryAbort.current = null
    }
  }

  const cancelQuery = () => {
    queryAbort.current?.abort()
  }

  const runExport = async (format: ExportFormat) => {
    if (!lastRunSql || !result || queryStatus === 'running' || exporting !== null) return
    setExporting(format)
    setExportStatus(null)
    try {
      const bytes = await engine.exportResult(lastRunSql, format, lastRunLimit)
      const base = stripFileExtension(session.fileName) || 'parquetcat'
      const extension = format === 'parquet' ? 'parquet' : format
      const mime =
        format === 'csv'
          ? 'text/csv;charset=utf-8'
          : format === 'json'
            ? 'application/json;charset=utf-8'
            : 'application/vnd.apache.parquet'
      downloadBytes(bytes, `${base}-result.${extension}`, mime)
      setExportStatus(
        `${format.toUpperCase()} exported (up to ${formatCount(lastRunLimit)} rows).`,
      )
    } catch (error) {
      setExportStatus(`Export failed: ${errorMessage(error)}`)
    } finally {
      setExporting(null)
    }
  }

  const onEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      void runQuery()
    }
  }

  return (
    <div className="panel-stack sql-panel">
      <section className="panel-intro">
        <div>
          <p className="eyebrow">
            <DatabaseIcon width={15} height={15} />{' '}
            {engineKind === 'sqlite' ? 'SQLite · sql.js in this tab' : 'DuckDB-Wasm · in this tab'}
          </p>
          <h2>SQL</h2>
          <p className="muted">
            {engineKind === 'sqlite'
              ? 'Queries run read-only in a Web Worker through sql.js. Results are bounded; external files are not accessible and OAuth tokens are never exposed to SQL.'
              : 'Queries run in a Web Worker through DuckDB-Wasm. Results are bounded; external network access is restricted and OAuth tokens are never exposed to SQL.'}
          </p>
        </div>
        {loaded && !shared && (
          <button
            type="button"
            className="button button-secondary"
            onClick={() => void discardDataset()}
            disabled={queryStatus === 'running' || exporting !== null}
          >
            Discard SQL dataset
          </button>
        )}
      </section>

      {!loaded && (
        <section className="sql-load-card">
          <div className="sql-load-head">
            <div>
              <h3>Prepare the dataset</h3>
              {isDrive ? (
                <p className="muted">
                  DuckDB-Wasm cannot reliably use authenticated Drive range requests. SQL therefore
                  requires an explicit snapshot of this file in this tab’s memory.
                </p>
              ) : (
                <p className="muted">
                  DuckDB will read this local file directly through its browser file handle. The
                  file is not uploaded.
                </p>
              )}
            </div>
            <span className="count-pill">{formatBytes(session.fileSize)}</span>
          </div>

          {isDrive && driveTooLarge && (
            <div className="notice notice-warning">
              <AlertIcon />
              <div>
                <strong>SQL is unavailable for this file</strong>
                <p>
                  The file is {formatBytes(session.fileSize)}, above the configured{' '}
                  {formatBytes(config.limits.driveSqlSnapshotBytes)} snapshot cap. Range-based
                  preview, schema and diagnostics still work. To query larger datasets, use a local
                  file or self-host with a deliberately higher cap.
                </p>
              </div>
            </div>
          )}

          {isDrive && !driveTooLarge && (
            <div className="notice notice-info">
              <AlertIcon />
              <div>
                <strong>Explicit full download for SQL</strong>
                <p>
                  Loading SQL will download all {formatBytes(session.fileSize)} in at most{' '}
                  {formatBytes(SNAPSHOT_CHUNK_BYTES)} range chunks and hold a copy in DuckDB-Wasm
                  memory. This is not a range-query preview and may use substantial memory on top
                  of DuckDB’s working set. The snapshot disappears when this tab is closed or the
                  dataset is discarded.
                </p>
              </div>
            </div>
          )}

          {loadStatus === 'loading' && (
            <div className="snapshot-progress" role="status" aria-live="polite">
              <div>
                <span className="spinner" />
                {isDrive
                  ? `Downloading snapshot… ${formatBytes(snapshotProgress)} of ${formatBytes(session.fileSize)}`
                  : 'Starting DuckDB-Wasm and registering the local file…'}
              </div>
              {isDrive && (
                <progress max={session.fileSize} value={snapshotProgress}>
                  {snapshotProgress} / {session.fileSize}
                </progress>
              )}
              <button
                type="button"
                className="button button-secondary"
                onClick={() => loadAbort.current?.abort()}
              >
                <StopIcon width={15} height={15} /> Cancel load
              </button>
            </div>
          )}

          {loadError && (
            <div className="notice notice-error">
              <AlertIcon />
              <div>
                <strong>SQL dataset could not be loaded</strong>
                <p>{loadError}</p>
                {!authConnected && (
                  <button type="button" className="link-button" onClick={onReconnect}>
                    Reconnect Drive
                  </button>
                )}
              </div>
            </div>
          )}

          {loadStatus !== 'loading' && (
            <div className="sql-load-actions">
              {isDrive && loadStatus === 'error' && (
                <button type="button" className="button button-secondary" onClick={onReconnect}>
                  Reconnect Drive
                </button>
              )}
              {isDrive && !confirmSnapshot ? (
                <button
                  type="button"
                  className="button button-primary"
                  disabled={driveTooLarge}
                  onClick={() => setConfirmSnapshot(true)}
                >
                  Load snapshot for SQL
                </button>
              ) : isDrive ? (
                <div className="confirm-row">
                  <span>
                    Download and register {formatBytes(session.fileSize)} for SQL?
                  </span>
                  <button
                    type="button"
                    className="button button-primary"
                    onClick={() => void loadDataset()}
                  >
                    Yes, load snapshot
                  </button>
                  <button
                    type="button"
                    className="button button-quiet"
                    onClick={() => setConfirmSnapshot(false)}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button type="button" className="button button-primary" onClick={() => void loadDataset()}>
                  Load local file for SQL
                </button>
              )}
              {loadStatus === 'cancelled' && <span className="muted">Load cancelled.</span>}
            </div>
          )}

          <p className="small muted">
            First use downloads the DuckDB-Wasm module and pinned Parquet/JSON/Excel extensions from
            this site (about 39 MiB) and starts a dedicated worker. No dataset or query is sent anywhere.
            {runtimeVersion ? ` Runtime: ${runtimeVersion}.` : ''}
          </p>
        </section>
      )}

      {loaded && (
        <>
          <div className="sql-workspace">
            <div className="sql-editor-wrap">
              <div className="sql-editor-head">
                <label htmlFor="sql-editor">Query</label>
                <div className="toolbar">
                  <label className="inline-field">
                    <span>Result limit</span>
                    <select
                      value={rowLimit}
                      onChange={event => setRowLimit(Number(event.target.value))}
                      disabled={queryStatus === 'running'}
                    >
                      {[100, 1000, 5000].map(value => (
                        <option key={value} value={value}>
                          {value.toLocaleString()}
                        </option>
                      ))}
                    </select>
                  </label>
                  {queryStatus === 'running' ? (
                    <button type="button" className="button button-secondary" onClick={cancelQuery}>
                      <StopIcon width={15} height={15} /> Cancel
                    </button>
                  ) : (
                    <button type="button" className="button button-primary" onClick={() => void runQuery()}>
                      <PlayIcon width={15} height={15} /> Run
                    </button>
                  )}
                </div>
              </div>
              <textarea
                id="sql-editor"
                ref={editorRef}
                className="sql-editor"
                value={sql}
                onChange={event => setSql(event.target.value)}
                onKeyDown={onEditorKeyDown}
                spellCheck={false}
                rows={8}
                aria-describedby="sql-editor-hint"
              />
              <div className="sql-editor-footer">
                <span id="sql-editor-hint" className="small muted">
                  {engineKind === 'sqlite'
                    ? 'Ctrl/Cmd+Enter runs. Read-only SELECT/WITH/VALUES plus EXPLAIN and non-assigning PRAGMA. One statement at a time; query_only is enabled.'
                    : 'Ctrl/Cmd+Enter runs. Read-only SELECT/WITH/FROM/SUMMARIZE plus DESCRIBE, SHOW and EXPLAIN (EXPLAIN ANALYZE disabled). One statement at a time. External URLs are rejected.'}
                </span>
                <span className="small muted">
                  {shared
                    ? session.kind === 'drive'
                      ? 'Drive snapshot in memory'
                      : engineKind === 'sqlite'
                        ? 'SQLite file in memory'
                        : 'DuckDB over this file'
                    : effectiveLoadKind === 'drive'
                      ? 'Drive snapshot in memory'
                      : 'Local file handle'}
                </span>
              </div>
            </div>

            <aside className="sql-examples" aria-label="Query examples">
              <h3>Examples</h3>
              {(engineKind === 'sqlite'
                ? [
                    'SELECT * FROM dataset LIMIT 100;',
                    'SELECT COUNT(*) AS total FROM dataset;',
                    'SELECT name, type FROM sqlite_master ORDER BY name;',
                    'PRAGMA table_info(dataset);',
                  ]
                : [
                    'SELECT * FROM dataset LIMIT 100;',
                    'SELECT COUNT(*) AS total FROM dataset;',
                    'DESCRIBE dataset;',
                    'SELECT * FROM dataset LIMIT 10;',
                  ]
              ).map(example => (
                <button
                  type="button"
                  key={example}
                  className="example-query"
                  onClick={() => {
                    setSql(example)
                    editorRef.current?.focus()
                  }}
                >
                  {example}
                </button>
              ))}
              <details className="history">
                <summary>Local query history</summary>
                <p className="small muted">
                  SQL text only, stored in this browser. Results and credentials are not saved.
                </p>
                {history.length === 0 ? (
                  <p className="small muted">No queries yet.</p>
                ) : (
                  <>
                    <ul className="history-list">
                      {history.map((entry, index) => (
                        <li key={`${entry.at}-${index}`}>
                          <button
                            type="button"
                            className="history-entry"
                            onClick={() => {
                              setSql(entry.sql)
                              editorRef.current?.focus()
                            }}
                            title={entry.sql}
                          >
                            {entry.sql.length > 120 ? `${entry.sql.slice(0, 120)}…` : entry.sql}
                          </button>
                        </li>
                      ))}
                    </ul>
                    <button
                      type="button"
                      className="button button-quiet"
                      onClick={() => {
                        setHistory([])
                        saveHistory([])
                      }}
                    >
                      Clear history
                    </button>
                  </>
                )}
              </details>
            </aside>
          </div>

          <div className="query-status" role="status" aria-live="polite">
            {queryStatus === 'running' && (
              <span>
                <span className="spinner" /> DuckDB is running the query…
              </span>
            )}
            {queryStatus === 'cancelled' && <span>Query cancelled.</span>}
            {queryStatus === 'error' && queryError && (
              <span className="inline-error">
                <AlertIcon width={15} height={15} /> {queryError}
                {!authConnected && (
                  <button type="button" className="link-button" onClick={onReconnect}>
                    Reconnect Drive
                  </button>
                )}
              </span>
            )}
            {result && queryStatus === 'success' && (
              <span className="muted">
                {formatCount(result.rowCount)} row{result.rowCount === 1 ? '' : 's'} ·{' '}
                {formatDuration(result.durationMs)} measured execution ·{' '}
                {result.columns.length} column{result.columns.length === 1 ? '' : 's'}
                {result.truncated ? ` · result limit ${formatCount(rowLimit)} reached` : ''}
              </span>
            )}
          </div>

          {result && (
            <section className="query-result">
              <div className="query-result-head">
                <h3>Result</h3>
                <div className="toolbar">
                  <button
                    type="button"
                    className="button button-secondary"
                    disabled={!lastRunSql || result.mode !== 'wrapped' || exporting !== null || queryStatus === 'running'}
                    onClick={() => void runExport('csv')}
                  >
                    <DownloadIcon width={15} height={15} /> {exporting === 'csv' ? 'Exporting…' : 'CSV'}
                  </button>
                  <button
                    type="button"
                    className="button button-secondary"
                    disabled={!lastRunSql || result.mode !== 'wrapped' || exporting !== null || queryStatus === 'running'}
                    onClick={() => void runExport('json')}
                  >
                    <DownloadIcon width={15} height={15} /> {exporting === 'json' ? 'Exporting…' : 'JSON'}
                  </button>
                  <button
                    type="button"
                    className="button button-secondary"
                    disabled={!lastRunSql || result.mode !== 'wrapped' || exporting !== null || queryStatus === 'running'}
                    onClick={() => void runExport('parquet')}
                  >
                    <DownloadIcon width={15} height={15} />{' '}
                    {exporting === 'parquet' ? 'Exporting…' : 'Parquet'}
                  </button>
                </div>
              </div>
              {exportStatus && <p className="small muted">{exportStatus}</p>}
              <SqlResultTable result={result} scrollRef={scrollRef} />
              <p className="small muted">
                Export re-runs the last successful query with the same {formatCount(lastRunLimit)}-row
                limit. Parquet export is produced by DuckDB. CSV and JSON bytes never leave this
                tab.
              </p>
            </section>
          )}
        </>
      )}

      {!result && loaded && (
        <section className="sql-placeholder">
          <CopyIcon width={18} height={18} />
          <p className="muted">Run a query to see a bounded result table here.</p>
        </section>
      )}

      <p className="small muted">
        {engineKind === 'sqlite'
          ? 'SQLite runs read-only in a Web Worker with query_only enabled; writes are rejected. One SQL statement is allowed at a time, results are bounded, and OAuth tokens are never exposed to SQL.'
          : 'SQL is wrapped in a read-only, row-limited subquery. Pinned DuckDB extensions are loaded only from this site; external URLs are rejected and OAuth tokens are never exposed to SQL.'}
      </p>
    </div>
  )
}

function SqlResultTable({
  result,
  scrollRef,
}: {
  result: SqlResult
  scrollRef: RefObject<HTMLDivElement | null>
}) {
  const columns = result.columns.slice(0, MAX_DISPLAY_COLUMNS)
  const widths = [88, ...columns.map(column => (/timestamp|date/i.test(column.type) ? 220 : 180))]
  const gridTemplate = widths.map(width => `${width}px`).join(' ')
  const totalWidth = widths.reduce((sum, width) => sum + width, 0)
  const virtualizer = useVirtualizer({
    count: result.rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 32,
    overscan: 12,
  })

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 })
  }, [result, scrollRef])

  return (
    <div className="result-table-shell">
      {result.columns.length > MAX_DISPLAY_COLUMNS && (
        <p className="small muted">
          Showing the first {MAX_DISPLAY_COLUMNS} of {result.columns.length} result columns.
        </p>
      )}
      <div
        ref={scrollRef}
        className="data-grid-viewport result-grid"
        role="grid"
        aria-label="SQL result"
        aria-rowcount={result.rows.length}
        aria-colcount={columns.length + 1}
      >
        <div className="data-grid-inner" style={{ minWidth: totalWidth }}>
          <div className="data-grid-header" role="row" style={{ gridTemplateColumns: gridTemplate }}>
            <div className="grid-header-cell row-number" role="columnheader">
              #
            </div>
            {columns.map(column => (
              <div className="grid-header-cell" key={column.key} role="columnheader" title={column.type}>
                <span className="column-name">{column.name}</span>
                <span className="column-type">{column.type}</span>
              </div>
            ))}
          </div>
          <div
            className="virtual-body"
            style={{ height: `${virtualizer.getTotalSize()}px` } as CSSProperties}
          >
            {virtualizer.getVirtualItems().map(virtualRow => {
              const row = result.rows[virtualRow.index]
              if (!row) return null
              return (
                <div
                  key={virtualRow.key}
                  className="data-grid-row"
                  role="row"
                  style={{
                    gridTemplateColumns: gridTemplate,
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  <div className="grid-cell row-number" role="gridcell">
                    {virtualRow.index}
                  </div>
                  {columns.map(column => {
                    const cell: Cell = row[column.key] ?? { kind: 'null' }
                    return (
                      <div
                        key={column.key}
                        className={`grid-cell cell-${cell.kind}`}
                        role="gridcell"
                        title={cell.kind === 'null' ? 'NULL' : cell.copyValue.slice(0, 500)}
                      >
                        {cell.kind === 'null' ? (
                          <span className="null-value" aria-label="null value">
                            NULL
                          </span>
                        ) : (
                          <span className="cell-text">{cell.text}</span>
                        )}
                      </div>
                    )
                  })}
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
