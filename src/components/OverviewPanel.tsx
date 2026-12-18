import type { DatasetInfo } from '../engines/parquet/types.js'
import type { TabularDatasetInfo } from '../engines/tabular/types.js'
import { isTabularInfo, type AnyDatasetInfo, type DatasetSourceKind } from '../dataset/types.js'
import { formatByteValue, formatBytes, formatCount } from '../utils/format.js'
import { AlertIcon, DatabaseIcon } from '../components/Icons.js'

export function OverviewPanel({
  info,
  sourceKind,
}: {
  info: AnyDatasetInfo
  sourceKind: DatasetSourceKind
}) {
  return isTabularInfo(info) ? (
    <TabularOverview info={info} sourceKind={sourceKind} />
  ) : (
    <ParquetOverview info={info} sourceKind={sourceKind} />
  )
}

function ParquetOverview({
  info,
  sourceKind,
}: {
  info: DatasetInfo
  sourceKind: DatasetSourceKind
}) {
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

function TabularOverview({
  info,
  sourceKind,
}: {
  info: TabularDatasetInfo
  sourceKind: DatasetSourceKind
}) {
  const isWorkbook = info.format === 'xlsx'
  const kindLabel = isWorkbook ? 'Sheets' : 'Tables'
  const processing =
    info.engine === 'stream'
      ? 'In-browser streaming preview over Google Drive byte ranges; SQL uses DuckDB-Wasm after an explicit full snapshot'
      : info.engine === 'sqlite'
        ? 'sql.js (SQLite in WebAssembly) in a Web Worker, opened read-only'
        : 'DuckDB-Wasm in a Web Worker, with signed extensions served from this site'
  const previewNote =
    info.engine === 'stream'
      ? 'Rows are streamed from Google Drive with sequential byte-range requests. The total row count is determined only when the whole file is scanned; SQL requires an explicit full-file snapshot.'
      : sourceKind === 'drive'
        ? 'This Drive file was downloaded in full into this tab’s memory before reading; Parquet and CSV/TSV/JSON/NDJSON previews use byte ranges.'
        : info.format === 'sqlite'
          ? 'The database file is loaded into this tab’s memory once and queried locally.'
          : 'The file stays on this device and is read by the in-browser engine.'
  return (
    <div className="panel-stack">
      <section className="panel-intro">
        <div>
          <p className="eyebrow">
            <DatabaseIcon width={15} height={15} /> {info.formatLabel} dataset
          </p>
          <h2>Overview</h2>
          <p className="muted">
            Read and previewed in this browser tab with {info.engineLabel}. No dataset bytes are
            uploaded to ParquetCat’s hosting server.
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
        <Fact label="Format" value={info.formatLabel} />
        <Fact
          label="Rows"
          value={
            info.rowCountKnown ? formatCount(info.numRows) : `${formatCount(info.numRows)}+`
          }
        />
        <Fact label="Columns" value={formatCount(info.topLevelColumnCount)} />
        <Fact label={kindLabel} value={formatCount(info.tables.length)} />
        <Fact label="File size" value={formatBytes(info.fileSize)} />
        <Fact label="Active table" value={info.activeTable?.label ?? 'None'} wide />
        <Fact label="Engine" value={info.engineLabel} wide />
      </section>

      <section className="data-section">
        <h3>Source details</h3>
        <dl className="definition-grid">
          <div>
            <dt>Processing</dt>
            <dd>{processing}</dd>
          </div>
          <div>
            <dt>Preview model</dt>
            <dd>{previewNote}</dd>
          </div>
          {info.attachedAs && (
            <div>
              <dt>Attached as</dt>
              <dd>
                <code>{info.attachedAs}</code> (read-only)
              </dd>
            </div>
          )}
          <div>
            <dt>Mutation</dt>
            <dd>Read-only. ParquetCat never modifies the source file.</dd>
          </div>
        </dl>
      </section>

      {info.tables.length > 1 && (
        <section className="data-section">
          <h3>{isWorkbook ? 'Worksheets' : 'Tables and views'}</h3>
          <div className="table-wrap compact scroll-y">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Schema</th>
                </tr>
              </thead>
              <tbody>
                {info.tables.map(table => (
                  <tr key={table.id}>
                    <td>{table.label}</td>
                    <td className="mono">{table.kind}</td>
                    <td className="mono">{table.schema ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <p className="small muted">
        This file is processed locally. Google Drive requests are read-only and no source file is
        modified.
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
