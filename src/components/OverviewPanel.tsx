import type { DatasetInfo } from '../engines/parquet/types.js'
import { formatByteValue, formatBytes, formatCount } from '../utils/format.js'
import { AlertIcon, DatabaseIcon } from '../components/Icons.js'

export function OverviewPanel({ info, sourceKind }: { info: DatasetInfo; sourceKind: 'local' | 'drive' }) {
  return (
    <div className="panel-stack">
      <section className="panel-intro">
        <div>
          <p className="eyebrow">
            <DatabaseIcon width={15} height={15} /> Parquet dataset
          </p>
          <h2>Overview</h2>
          <p className="muted">
            Footer metadata was read without loading the file. Data previews fetch only the ranges
            needed for the selected rows and columns.
          </p>
        </div>
        <span className={`source-badge source-${sourceKind}`}>
          {sourceKind === 'drive' ? 'Google Drive' : 'Local file'}
        </span>
      </section>

      {info.warnings.length > 0 && (
        <section className="notice notice-warning" aria-label="File warnings">
          <AlertIcon />
          <div>
            <strong>Read before exploring</strong>
            <ul>
              {info.warnings.map(warning => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </div>
        </section>
      )}

      <section className="facts-grid" aria-label="Dataset facts">
        <Fact label="Rows" value={formatCount(info.numRows)} />
        <Fact label="Columns" value={formatCount(info.topLevelColumnCount)} />
        <Fact label="Leaf columns" value={formatCount(info.leafColumnCount)} />
        <Fact label="Row groups" value={formatCount(info.numRowGroups)} />
        <Fact label="File size" value={formatBytes(info.fileSize)} />
        <Fact label="Parquet version" value={String(info.parquetVersion)} />
        <Fact label="Footer size" value={formatBytes(info.metadataLength)} />
        <Fact label="Creator" value={info.createdBy || 'Not recorded'} wide />
      </section>

      <section className="side-by-side">
        <div className="data-section">
          <h3>Compression</h3>
          <div className="table-wrap compact">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Codec</th>
                  <th scope="col">Chunks</th>
                  <th scope="col">Compressed</th>
                  <th scope="col">Uncompressed</th>
                </tr>
              </thead>
              <tbody>
                {info.codecs.map(codec => (
                  <tr key={codec.codec}>
                    <td className="mono">{codec.codec}</td>
                    <td>{formatCount(codec.chunks)}</td>
                    <td>{formatByteValue(codec.compressedBytes)}</td>
                    <td>{formatByteValue(codec.uncompressedBytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="data-section">
          <h3>Row groups</h3>
          <p className="muted small">
            {info.rowGroupsTruncated
              ? `Showing the first ${formatCount(info.rowGroups.length)} of ${formatCount(info.numRowGroups)} row groups.`
              : `${formatCount(info.numRowGroups)} row groups. Sizes are from the footer.`}
          </p>
          <div className="table-wrap compact scroll-y">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Rows</th>
                  <th scope="col">Compressed</th>
                  <th scope="col">Uncompressed</th>
                </tr>
              </thead>
              <tbody>
                {info.rowGroups.map(group => (
                  <tr key={group.index}>
                    <td className="mono">{group.index}</td>
                    <td>{formatCount(group.numRows)}</td>
                    <td>{formatByteValue(group.compressedBytes)}</td>
                    <td>{formatByteValue(group.uncompressedBytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="data-section">
        <details>
          <summary>
            <span>Key-value metadata</span>
            <span className="muted small">
              {info.keyValueMetadata.length === 0
                ? 'none'
                : `${info.keyValueMetadata.length} entries`}
            </span>
          </summary>
          {info.keyValueMetadata.length === 0 ? (
            <p className="muted small">This file does not declare key-value metadata.</p>
          ) : (
            <>
              <div className="table-wrap compact">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Key</th>
                      <th scope="col">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {info.keyValueMetadata.map((entry, index) => (
                      <tr key={`${entry.key}-${index}`}>
                        <td className="mono">{entry.key}</td>
                        <td className="pre-wrap">{entry.value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {info.keyValueMetadataTruncated && (
                <p className="muted small">
                  Metadata display was truncated to stay within ParquetCat’s safety limits.
                </p>
              )}
            </>
          )}
        </details>
      </section>

      <p className="small muted">
        ParquetCat does not modify this file. Drive access is read-only: <code>drive.file</code>{' '}
        reads files opened with ParquetCat, and <code>drive.install</code> adds ParquetCat to
        Drive’s Open with menu.
      </p>
    </div>
  )
}

function Fact({ label, value, wide = false }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={`fact${wide ? ' fact-wide' : ''}`}>
      <span className="fact-label">{label}</span>
      <span className="fact-value" title={value}>
        {value}
      </span>
    </div>
  )
}
