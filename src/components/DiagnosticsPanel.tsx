import type { DiagnosticsStore } from '../diagnostics/store.js'
import { isTabularInfo, type AnyDatasetInfo, type DatasetSourceKind } from '../dataset/types.js'
import { useDiagnostics } from '../hooks/useDiagnostics.js'
import {
  formatBytes,
  formatDuration,
  formatPercent,
  formatTimestamp,
} from '../utils/format.js'
import { ActivityIcon, RefreshIcon } from './Icons.js'

export function DiagnosticsPanel({
  diagnostics,
  sourceKind,
  fileName,
  info,
}: {
  diagnostics: DiagnosticsStore
  sourceKind: DatasetSourceKind
  fileName: string
  info: AnyDatasetInfo
}) {
  const metrics = useDiagnostics(diagnostics)
  const hitRate = formatPercent(metrics.cacheHits, metrics.cacheReads)
  const partialRate = formatPercent(metrics.cachePartialHits, metrics.cacheReads)
  const query = metrics.query
  const tabular = isTabularInfo(info)

  return (
    <div className="panel-stack">
      <section className="panel-intro">
        <div>
          <p className="eyebrow">
            <ActivityIcon width={15} height={15} /> Measured in this tab
          </p>
          <h2>Diagnostics</h2>
          <p className="muted">
            These values are observed by ParquetCat’s storage layer and query engine for{' '}
            <span className="mono">{fileName}</span>. They are not estimates.
          </p>
        </div>
        <button
          type="button"
          className="button button-secondary"
          onClick={() => diagnostics.reset()}
        >
          <RefreshIcon width={15} height={15} /> Reset counters
        </button>
      </section>

      {sourceKind === 'local' && (
        <p className="notice notice-info">
          This is a local file. All remote transfer counters stay at zero; cache readings measure
          local block reads.
        </p>
      )}

      <section className="metrics-grid" aria-label="Storage metrics">
        <Metric label="Range HTTP requests" value={String(metrics.httpRequests)} />
        <Metric label="Range payload received" value={formatBytes(metrics.remoteBytes)} />
        <Metric label="Successful range requests" value={String(metrics.successfulRequests)} />
        <Metric label="Failed range requests" value={String(metrics.failedRequests)} />
        <Metric label="Retries" value={String(metrics.retries)} />
        <Metric label="Cache reads" value={String(metrics.cacheReads)} />
        <Metric label="Full cache hit rate" value={hitRate} />
        <Metric label="Partial cache hits" value={`${partialRate} (${metrics.cachePartialHits})`} />
        <Metric label="Bytes served from cache" value={formatBytes(metrics.bytesFromCache)} />
        <Metric
          label="Cache memory"
          value={`${formatBytes(metrics.cacheBytes)} / ${formatBytes(metrics.cacheMaxBytes)}`}
        />
        <Metric label="Cached blocks" value={String(metrics.cacheBlocks)} />
        <Metric label="Multi-block range fetches" value={String(metrics.coalescedFetches)} />
        <Metric label="Blocks in those fetches" value={String(metrics.coalescedBlocks)} />
        <Metric label="Queries run" value={String(metrics.queryCount)} />
        <Metric
          label="Last query time"
          value={query.status === 'running' ? 'running' : formatDuration(query.durationMs)}
        />
        <Metric
          label="Last query rows"
          value={
            query.rows === null
              ? '—'
              : `${query.rows.toLocaleString()}${query.truncated ? ' (truncated)' : ''}`
          }
        />
      </section>

      {metrics.snapshot.loaded && (
        <section className="data-section">
          <h3>{tabular ? 'Dataset loading' : 'SQL snapshot'}</h3>
          <dl className="definition-grid">
            <div>
              <dt>Kind</dt>
              <dd>
                {metrics.snapshot.kind === 'drive-snapshot'
                  ? tabular
                    ? 'Drive full snapshot'
                    : 'Drive snapshot'
                  : tabular
                    ? info.format === 'sqlite'
                      ? 'Local SQLite database in memory'
                      : 'Local file processed in browser'
                    : 'Local file handle'}
              </dd>
            </div>
            <div>
              <dt>{tabular ? 'File size' : 'Bytes staged'}</dt>
              <dd>{formatBytes(metrics.snapshot.bytes)}</dd>
            </div>
            <div>
              <dt>Load time</dt>
              <dd>{formatDuration(metrics.snapshot.durationMs)}</dd>
            </div>
          </dl>
        </section>
      )}

      <section className="data-section">
        <h3>Recent range requests</h3>
        <p className="muted small">
          Newest first, capped at 100 entries. The Drive metadata request that opens the file is not
          part of this range-request log. No headers or credentials are recorded.
        </p>
        {metrics.recentRequests.length === 0 ? (
          <p className="empty-inline">No range requests have been made yet.</p>
        ) : (
          <div className="table-wrap scroll-y">
            <table className="data-table log-table">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Offset</th>
                  <th scope="col">Length</th>
                  <th scope="col">Attempt</th>
                  <th scope="col">Status</th>
                  <th scope="col">Bytes</th>
                  <th scope="col">Duration</th>
                  <th scope="col">Content-Range</th>
                  <th scope="col">Outcome</th>
                </tr>
              </thead>
              <tbody>
                {metrics.recentRequests.map(entry => (
                  <tr key={entry.id}>
                    <td className="nowrap">{formatTimestamp(entry.at)}</td>
                    <td className="mono">{entry.offset.toLocaleString()}</td>
                    <td className="mono">{entry.length.toLocaleString()}</td>
                    <td>{entry.attempt}</td>
                    <td className="mono">{entry.status === null ? 'no response' : entry.status}</td>
                    <td>{formatBytes(entry.receivedBytes)}</td>
                    <td>{formatDuration(entry.durationMs)}</td>
                    <td>{entry.contentRange}</td>
                    <td>
                      <span className={`outcome outcome-${entry.outcome}`}>
                        {entry.outcome === 'success'
                          ? 'OK'
                          : entry.outcome === 'aborted'
                            ? 'Cancelled'
                            : 'Failed'}
                      </span>
                      {entry.errorCode && <span className="muted small block">{entry.errorCode}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p className="small muted">
        Cache hit rate is full hits ÷ cache reads. Partial hits are reported separately. Bytes
        received counts payload bytes read by JavaScript, not TCP overhead or the opening metadata
        request.
      </p>
    </div>
  )
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="metric">
      <span className="metric-label">{label}</span>
      <span className="metric-value mono">{value}</span>
    </div>
  )
}
