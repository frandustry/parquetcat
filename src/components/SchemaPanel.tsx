import type { CSSProperties } from 'react'
import type { ColumnInfo, DatasetInfo, SchemaNode } from '../engines/parquet/types.js'
import type { TabularDatasetInfo } from '../engines/tabular/types.js'
import { isTabularInfo, type AnyDatasetInfo } from '../dataset/types.js'
import { AlertIcon } from '../components/Icons.js'
import { formatByteValue, formatCount } from '../utils/format.js'

export function SchemaPanel({ info }: { info: AnyDatasetInfo }) {
  return isTabularInfo(info) ? <TabularSchema info={info} /> : <ParquetSchema info={info} />
}

function TabularSchema({ info }: { info: TabularDatasetInfo }) {
  return (
    <div className="panel-stack">
      <section className="panel-intro">
        <div>
          <p className="eyebrow">Declared and inferred column types</p>
          <h2>Schema</h2>
          <p className="muted">
            {info.engine === 'stream'
              ? 'Column names and types are inferred from the previewed rows. Loading SQL uses DuckDB inference over the full file snapshot.'
              : info.engine === 'sqlite'
                ? 'Column types come from the SQLite schema. SQLite uses type affinity, so a column may contain values that do not match its declared type.'
                : `Column names and types are described by DuckDB for ${info.activeTable?.label ?? 'the active table'}. They are inferred from the file or declared by the database.`}
          </p>
        </div>
        <span className="source-badge">
          {info.topLevelColumnCount} columns
        </span>
      </section>

      {info.warnings.length > 0 && (
        <div className="notice notice-warning compact">
          <AlertIcon width={15} height={15} />
          <div>
            {info.warnings.map(warning => (
              <p key={warning}>{warning}</p>
            ))}
          </div>
        </div>
      )}

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Column</th>
              <th scope="col">Type</th>
              <th scope="col">Nullable</th>
            </tr>
          </thead>
          <tbody>
            {info.columns.map((column, index) => (
              <tr key={`${column.name}-${index}`}>
                <td className="mono">{index}</td>
                <td className="mono">{column.name}</td>
                <td className="mono">{column.type}</td>
                <td>{column.nullable ? 'Yes' : 'No'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="small muted">
        {info.engine === 'stream'
          ? 'Streaming preview types are inferred from the rows read so far. The full schema may differ when SQL loads the complete file snapshot.'
          : info.engine === 'sqlite'
            ? 'SQLite is opened read-only. No writes are issued, and PRAGMA query_only is enabled for queries.'
            : 'DuckDB reads the file with a fixed set of vendored extensions from this origin. No type inference or query accesses the network.'}
      </p>
    </div>
  )
}

function ParquetSchema({ info }: { info: DatasetInfo }) {
  const columnByName = new Map(info.columns.map(column => [column.name, column]))
  return (
    <div className="panel-stack">
      <section className="panel-intro">
        <div>
          <p className="eyebrow">Physical and logical types</p>
          <h2>Schema</h2>
          <p className="muted">
            Expand a column to see nested fields, codecs, encodings and writer-reported statistics.
          </p>
        </div>
        <span className="source-badge">
          {info.topLevelColumnCount} columns · {info.leafColumnCount} leaves
        </span>
      </section>

      <div className="schema-legend small muted">
        <span><span className="type-chip">TYPE</span> physical</span>
        <span><span className="type-chip type-logical">LOGICAL</span> annotation</span>
        <span>NULL = nullable</span>
      </div>

      <div className="schema-tree" role="tree" aria-label="Parquet schema">
        {info.schema.map(node => (
          <SchemaNodeView
            key={node.path.join('.') || node.name}
            node={node}
            depth={0}
            column={columnByName.get(node.name) ?? null}
          />
        ))}
      </div>

      <p className="small muted">
        Statistics come from the file’s footer. Writers may omit them; null counts shown here are
        reported values, not a scan of the data.
      </p>
    </div>
  )
}

function SchemaNodeView({
  node,
  depth,
  column,
}: {
  node: SchemaNode
  depth: number
  column: ColumnInfo | null
}) {
  const isGroup = node.children.length > 0
  return (
    <details
      className="schema-node"
      style={{ '--schema-depth': depth } as CSSProperties}
    >
      <summary>
        <span className="schema-name">
          <code>{node.name}</code>
          {node.repetitionType === 'REQUIRED' ? (
            <span className="schema-flag">required</span>
          ) : node.repetitionType === 'REPEATED' ? (
            <span className="schema-flag">repeated</span>
          ) : (
            <span className="schema-flag">nullable</span>
          )}
        </span>
        <span className="schema-types">
          <span className="type-chip">{node.physicalType ?? 'group'}</span>
          {node.logicalType && <span className="type-chip type-logical">{node.logicalType}</span>}
          {!node.logicalType && node.convertedType && (
            <span className="type-chip type-logical">{node.convertedType}</span>
          )}
          {node.precision !== null && node.scale !== null && (
            <span className="type-chip">precision {node.precision} · scale {node.scale}</span>
          )}
        </span>
      </summary>

      <div className="schema-children">
        {node.fieldId !== null && (
          <p className="small muted">Field ID: <code>{node.fieldId}</code></p>
        )}
        {isGroup && node.children.map(child => (
          <SchemaNodeView
            key={child.path.join('.') || child.name}
            node={child}
            depth={depth + 1}
            column={column}
          />
        ))}
        {!isGroup && column && column.path.length === 1 && (
          <ColumnDetails column={column} />
        )}
        {!isGroup && (!column || column.path.length > 1) && (
          <p className="small muted">Leaf column. Statistics are shown on the top-level column.</p>
        )}
      </div>
    </details>
  )
}

function ColumnDetails({ column }: { column: ColumnInfo }) {
  return (
    <div className="column-details">
      {column.warning && (
        <div className="notice notice-warning compact">
          <AlertIcon width={15} height={15} />
          <span>{column.warning}</span>
        </div>
      )}
      <dl className="definition-grid">
        <div>
          <dt>Codecs</dt>
          <dd>{column.codecs.join(', ') || 'Unknown'}</dd>
        </div>
        <div>
          <dt>Encodings</dt>
          <dd>{column.encodings.join(', ') || 'Unknown'}</dd>
        </div>
        <div>
          <dt>Compressed</dt>
          <dd>{formatByteValue(column.compressedBytes)}</dd>
        </div>
        <div>
          <dt>Values</dt>
          <dd>{formatCount(column.numValues)}</dd>
        </div>
      </dl>
      {column.statistics ? (
        <div className="stats-block">
          <h4>
            Statistics{' '}
            <span className="muted small">
              row group {column.statistics.rowGroupIndex}
              {column.statistics.path.length > 1
                ? ` · leaf ${column.statistics.path.join('.')}`
                : ''}
            </span>
          </h4>
          <dl className="definition-grid">
            <div>
              <dt>Min</dt>
              <dd className="mono break-all">{column.statistics.min ?? 'not recorded'}</dd>
            </div>
            <div>
              <dt>Max</dt>
              <dd className="mono break-all">{column.statistics.max ?? 'not recorded'}</dd>
            </div>
            <div>
              <dt>Null count</dt>
              <dd>
                {column.statistics.nullCount === null
                  ? 'not recorded'
                  : formatCount(column.statistics.nullCount)}
              </dd>
            </div>
            <div>
              <dt>Distinct count</dt>
              <dd>
                {column.statistics.distinctCount === null
                  ? 'not recorded'
                  : formatCount(column.statistics.distinctCount)}
              </dd>
            </div>
          </dl>
          <p className="small muted">
            Available in {column.statisticsRowGroups} row group
            {column.statisticsRowGroups === 1 ? '' : 's'}.
            {column.statistics.minExact === false || column.statistics.maxExact === false
              ? ' Some bounds are inexact.'
              : ' Bounds are marked exact.'}
          </p>
        </div>
      ) : (
        <p className="small muted">No column statistics were recorded for this column.</p>
      )}
    </div>
  )
}
