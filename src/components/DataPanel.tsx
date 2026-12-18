import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  getCoreRowModel,
  useLegacyTable,
  type LegacyColumnDef,
} from '@tanstack/react-table/legacy'
import { isTabularInfo, type AnyDatasetInfo, type DatasetSession } from '../dataset/types.js'
import type { Cell, PreviewColumnType, PreviewResult } from '../engines/parquet/types.js'
import { config } from '../config.js'
import { formatBytes, formatCount, formatDuration } from '../utils/format.js'
import { copyText } from '../utils/clipboard.js'
import { errorMessage } from '../utils/errors.js'
import {
  AlertIcon,
  ChevronIcon,
  CloseIcon,
  CopyIcon,
  RefreshIcon,
  StopIcon,
} from './Icons.js'

const TABLE_ROW_HEIGHT = 32

interface TableRow {
  rowIndex: number
  cells: Record<string, Cell>
}

type Status = 'loading' | 'ready' | 'error' | 'cancelled'

interface Props {
  session: DatasetSession
  info: AnyDatasetInfo
  authConnected: boolean
  onAuthRequired: () => void
  onReconnect: () => void
}

function initialColumns(info: AnyDatasetInfo): string[] {
  if (isTabularInfo(info)) {
    return info.columns
      .slice(0, Math.min(50, config.limits.maxPreviewColumns))
      .map(column => column.name)
  }
  return info.columns.slice(0, Math.min(50, config.limits.maxPreviewColumns)).map(c => c.name)
}

function pickerColumns(info: AnyDatasetInfo): Array<{ name: string; type: string }> {
  if (isTabularInfo(info)) {
    return info.columns.map(column => ({ name: column.name, type: column.type }))
  }
  return info.columns.map(column => ({
    name: column.name,
    type: column.logicalType ?? column.physicalType ?? 'group',
  }))
}

function columnWidth(column: PreviewColumnType): number {
  if (column.isTimestamp) return 210
  if (column.isDate) return 140
  const type = column.physicalType
  if (type === 'BOOLEAN') return 110
  if (type === 'INT32' || type === 'INT64' || type === 'FLOAT' || type === 'DOUBLE') return 160
  if (type === 'BYTE_ARRAY' || type === 'FIXED_LEN_BYTE_ARRAY') return 260
  return 220
}

function cellKey(rowIndex: number, column: string): string {
  return `${rowIndex}\u0000${column}`
}

export function DataPanel({
  session,
  info,
  authConnected,
  onAuthRequired,
  onReconnect,
}: Props) {
  const tabular = isTabularInfo(info) ? info : null
  const rowsSupported = info.numRows <= BigInt(Number.MAX_SAFE_INTEGER)
  const [selectedColumns, setSelectedColumns] = useState<string[]>(() => initialColumns(info))
  const [pageSize, setPageSize] = useState(config.limits.defaultPreviewRows)
  const [offset, setOffset] = useState(0)
  const [result, setResult] = useState<PreviewResult | null>(null)
  const [status, setStatus] = useState<Status>('loading')
  const [error, setError] = useState<string | null>(null)
  const [durationMs, setDurationMs] = useState<number | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<{ row: number; column: number } | null>(null)
  const [activeCell, setActiveCell] = useState<{ row: number; column: number } | null>(null)
  const [inspected, setInspected] = useState<{
    cell: Cell
    column: string
    rowIndex: number
  } | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const abortRef = useRef<AbortController | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const selectedKey = selectedColumns.join('\u0000')

  useEffect(() => {
    if (!rowsSupported) return
    const controller = new AbortController()
    abortRef.current?.abort()
    abortRef.current = controller
    setStatus('loading')
    setError(null)
    const started = performance.now()
    session.preview({ offset, limit: pageSize, columns: selectedColumns }, controller.signal).then(
      response => {
        if (controller.signal.aborted) return
        setResult(response.result)
        setDurationMs(response.durationMs)
        setStatus('ready')
        setSelection(new Set())
        setAnchor(null)
        setActiveCell(null)
        requestAnimationFrame(() => {
          scrollRef.current?.scrollTo({ top: 0 })
        })
      },
      err => {
        if (controller.signal.aborted) return
        if (session.isAuthError(err)) onAuthRequired()
        setError(errorMessage(err))
        setDurationMs(performance.now() - started)
        setStatus('error')
      },
    )
    return () => controller.abort()
  }, [
    onAuthRequired,
    offset,
    pageSize,
    reloadKey,
    rowsSupported,
    selectedColumns,
    selectedKey,
    session,
  ])

  useEffect(() => {
    setSelection(new Set())
    setAnchor(null)
    setActiveCell(null)
  }, [offset, pageSize])

  const data = useMemo<TableRow[]>(() => {
    if (!result) return []
    return result.rows.map((cells, index) => ({
      rowIndex: result.offset + index,
      cells,
    }))
  }, [result])

  const tableColumns = useMemo<LegacyColumnDef<TableRow, unknown>[]>(() => {
    const visible = result?.columns ?? []
    return [
      {
        id: '__row',
        header: '#',
        accessorFn: (row: TableRow) => row.rowIndex,
      },
      ...visible.map(column => ({
        id: column.name,
        header: column.name,
        accessorFn: (row: TableRow): unknown => row.cells[column.name] ?? { kind: 'null' },
      })),
    ]
  }, [result])

  const table = useLegacyTable({
    data,
    columns: tableColumns,
    getCoreRowModel: getCoreRowModel(),
  })

  const rowVirtualizer = useVirtualizer({
    count: data.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => TABLE_ROW_HEIGHT,
    overscan: 12,
  })

  const visibleColumns = useMemo(() => result?.columns ?? [], [result])
  const widths = useMemo(
    () => [88, ...visibleColumns.map(columnWidth)],
    [visibleColumns],
  )
  const gridTemplate = widths.map(width => `${width}px`).join(' ')
  const totalWidth = widths.reduce((sum, width) => sum + width, 0)

  const effectiveTotalRows = Number(result?.availableRows ?? info.numRows)
  const rowCountKnown = result?.totalRowsKnown ?? tabular?.rowCountKnown ?? true
  const hasMore = result?.hasMore ?? false
  const totalPages = Math.max(1, Math.ceil(effectiveTotalRows / pageSize))
  const currentPage = Math.floor(offset / pageSize) + 1
  const pageStart = effectiveTotalRows === 0 ? 0 : offset + 1
  const pageEnd = result
    ? result.offset + result.rows.length
    : Math.min(effectiveTotalRows, offset + pageSize)

  useEffect(() => {
    if (!result || !result.totalRowsKnown) return
    const total = Number(result.availableRows)
    const maxOffset = total <= 0 ? 0 : Math.floor((total - 1) / pageSize) * pageSize
    if (offset > maxOffset) setOffset(maxOffset)
  }, [offset, pageSize, result])

  const goToPage = (page: number) => {
    if (!Number.isFinite(page) || !rowCountKnown) return
    const clamped = Math.min(totalPages, Math.max(1, Math.floor(page)))
    setOffset((clamped - 1) * pageSize)
  }

  const cancelPreview = () => {
    abortRef.current?.abort()
    setStatus('cancelled')
  }

  const toggleSelection = (
    row: number,
    columnIndex: number,
    event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean },
  ) => {
    const column = visibleColumns[columnIndex]
    if (!column) return
    const key = cellKey(row, column.name)
    setActiveCell({ row, column: columnIndex })
    if (event.shiftKey && anchor) {
      const rowStart = Math.min(anchor.row, row)
      const rowEnd = Math.max(anchor.row, row)
      const colStart = Math.min(anchor.column, columnIndex)
      const colEnd = Math.max(anchor.column, columnIndex)
      const next = new Set<string>()
      for (let r = rowStart; r <= rowEnd; r += 1) {
        for (let c = colStart; c <= colEnd; c += 1) {
          const col = visibleColumns[c]
          if (col) next.add(cellKey(r, col.name))
        }
      }
      setSelection(next)
      return
    }
    if (event.ctrlKey || event.metaKey) {
      const next = new Set(selection)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      setSelection(next)
      setAnchor({ row, column: columnIndex })
      return
    }
    setSelection(new Set([key]))
    setAnchor({ row, column: columnIndex })
  }

  const copySelection = async () => {
    if (!result || selection.size === 0) return
    const selected = [...selection]
      .map(key => {
        const [rowText, column] = key.split('\u0000')
        return { row: Number(rowText), column: column ?? '' }
      })
      .filter(item => Number.isFinite(item.row) && item.column)
    if (selected.length === 0) return
    const uniqueRows = [...new Set(selected.map(item => item.row))].sort((a, b) => a - b)
    const uniqueColumns = visibleColumns
      .map(column => column.name)
      .filter(name => selected.some(item => item.column === name))
    let text: string
    if (selected.length === 1) {
      const first = selected[0]!
      const row = result.rows[first.row - result.offset]
      const cell = row?.[first.column]
      if (!cell) return
      text = cell.kind === 'null' ? 'NULL' : cell.copyValue
    } else {
      const lines = [uniqueColumns.join('\t')]
      for (const rowIndex of uniqueRows) {
        const row = result.rows[rowIndex - result.offset]
        lines.push(
          uniqueColumns
            .map(column => {
              if (!selection.has(cellKey(rowIndex, column))) return ''
              const cell = row?.[column]
              return cell && cell.kind !== 'null' ? cell.copyValue.replace(/[\t\n\r]/g, ' ') : 'NULL'
            })
            .join('\t'),
        )
      }
      text = lines.join('\n')
    }
    const ok = await copyText(text)
    setCopyState(ok ? 'copied' : 'failed')
    setTimeout(() => setCopyState('idle'), 2000)
  }

  const onGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (result?.rows.length === 0 || visibleColumns.length === 0) return
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
      if (selection.size > 0) {
        event.preventDefault()
        void copySelection()
      }
      return
    }
    if (event.key === 'Escape') {
      setSelection(new Set())
      setActiveCell(null)
      return
    }
    const active = activeCell ?? { row: result?.offset ?? 0, column: 0 }
    if (event.key === 'i' || event.key === 'I') {
      const column = visibleColumns[active.column]
      const row = result?.rows[active.row - (result?.offset ?? 0)]
      const cell = column ? row?.[column.name] : undefined
      if (column && cell && 'detail' in cell && cell.detail) {
        event.preventDefault()
        setInspected({ cell, column: column.name, rowIndex: active.row })
      }
      return
    }
    let nextRow = active.row
    let nextColumn = active.column
    if (event.key === 'ArrowDown') nextRow += 1
    else if (event.key === 'ArrowUp') nextRow -= 1
    else if (event.key === 'ArrowRight') nextColumn += 1
    else if (event.key === 'ArrowLeft') nextColumn -= 1
    else if (event.key === 'Home') nextColumn = 0
    else if (event.key === 'End') nextColumn = visibleColumns.length - 1
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (active.row >= (result?.offset ?? 0) && active.row < (result?.offset ?? 0) + result!.rows.length) {
        toggleSelection(active.row, active.column, {
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
        })
      }
      return
    } else {
      return
    }
    event.preventDefault()
    const maxRow = (result?.offset ?? 0) + (result?.rows.length ?? 0) - 1
    nextRow = Math.max(result?.offset ?? 0, Math.min(maxRow, nextRow))
    nextColumn = Math.max(0, Math.min(visibleColumns.length - 1, nextColumn))
    setActiveCell({ row: nextRow, column: nextColumn })
    rowVirtualizer.scrollToIndex(nextRow - (result?.offset ?? 0), { align: 'auto' })
    requestAnimationFrame(() => {
      const cell = scrollRef.current?.querySelector<HTMLElement>(
        `[data-cell="${nextRow}:${nextColumn}"]`,
      )
      cell?.focus()
    })
  }

  if (!rowsSupported) {
    return (
      <div className="panel-stack">
        <h2>Data</h2>
        <div className="notice notice-warning">
          <AlertIcon />
          <div>
            <strong>Interactive preview unavailable</strong>
            <p>
              This file declares more rows than JavaScript can address safely. Metadata and schema
              remain available, but ParquetCat will not risk an imprecise row range.
            </p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="panel-stack data-panel">
      <section className="panel-intro">
        <div>
          <p className="eyebrow">Virtualized preview</p>
          <h2>Data</h2>
          <p className="muted">
            {tabular
              ? `Runs a bounded ${tabular.engineLabel} preview query for the selected table and columns.`
              : 'Reads only selected columns and the row groups needed for this page where offset indexes allow.'}
          </p>
        </div>
        <div className="toolbar">
          <button
            type="button"
            className="button button-secondary"
            onClick={() => setReloadKey(value => value + 1)}
            disabled={status === 'loading'}
          >
            <RefreshIcon width={15} height={15} /> Reload
          </button>
          {status === 'loading' && (
            <button type="button" className="button button-secondary" onClick={cancelPreview}>
              <StopIcon width={15} height={15} /> Cancel
            </button>
          )}
          <button
            type="button"
            className="button button-secondary"
            onClick={() => void copySelection()}
            disabled={selection.size === 0}
            title="Copy selected cells as TSV"
          >
            <CopyIcon width={15} height={15} /> Copy
          </button>
        </div>
      </section>

      <div className="data-toolbar">
        <ColumnPicker
          columns={pickerColumns(info)}
          selected={selectedColumns}
          max={config.limits.maxPreviewColumns}
          onApply={columns => {
            setSelectedColumns(columns)
            setReloadKey(value => value + 1)
          }}
        />
        <label className="inline-field">
          <span>Rows per page</span>
          <select
            value={pageSize}
            onChange={event => {
              const next = Number(event.target.value)
              setPageSize(next)
              setOffset(current =>
                rowCountKnown
                  ? Math.min(
                      current,
                      Math.max(0, (Math.ceil(effectiveTotalRows / next) - 1) * next),
                    )
                  : current,
              )
            }}
          >
            {[50, 100, 250, 500].map(size => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
        <div className="pagination" aria-label="Pagination">
          <button
            type="button"
            className="button button-quiet"
            onClick={() => setOffset(0)}
            disabled={offset === 0 || status === 'loading'}
            aria-label="First page"
          >
            First
          </button>
          <button
            type="button"
            className="button button-quiet"
            onClick={() => setOffset(Math.max(0, offset - pageSize))}
            disabled={offset === 0 || status === 'loading'}
          >
            Previous
          </button>
          <span className="page-indicator">
            {rowCountKnown ? `Page ${currentPage} of ${totalPages}` : `Page ${currentPage}`}
          </span>
          <button
            type="button"
            className="button button-quiet"
            onClick={() => setOffset(offset + pageSize)}
            disabled={status === 'loading' || (!hasMore && currentPage >= totalPages)}
          >
            Next
          </button>
          <button
            type="button"
            className="button button-quiet"
            onClick={() => setOffset((totalPages - 1) * pageSize)}
            disabled={!rowCountKnown || currentPage >= totalPages || status === 'loading'}
            aria-label="Last page"
          >
            Last
          </button>
        </div>
        <label className="inline-field jump-field">
          <span>Go to page</span>
          <input
            type="number"
            min={1}
            max={totalPages}
            value={currentPage}
            onChange={event => goToPage(Number(event.target.value))}
            aria-label="Go to page"
            disabled={!rowCountKnown}
          />
        </label>
      </div>

      <div className="table-status" role="status" aria-live="polite">
        {status === 'loading' && (
          <span className="loading-text">
            {tabular ? 'Reading preview rows…' : 'Reading selected ranges…'}
          </span>
        )}
        {status === 'cancelled' && <span>Cancelled. The last successful page remains below.</span>}
        {error && (
          <span className="inline-error">
            <AlertIcon width={15} height={15} /> {error}{' '}
            <button type="button" className="link-button" onClick={() => setReloadKey(v => v + 1)}>
              Try again
            </button>
            {!authConnected && (
              <button type="button" className="link-button" onClick={onReconnect}>
                Reconnect Drive
              </button>
            )}
          </span>
        )}
        {result && (
          <span className="muted">
            {rowCountKnown ? (
              <>
                Rows {formatCount(pageStart)}–{formatCount(pageEnd)} of{' '}
                {formatCount(effectiveTotalRows)}
              </>
            ) : (
              <>
                Rows {formatCount(pageStart)}–{formatCount(pageEnd)} ·{' '}
                {formatCount(effectiveTotalRows)} rows loaded so far
                {hasMore ? ' · more available' : ''}
              </>
            )}{' '}
            · {result.columns.length} of {formatCount(info.topLevelColumnCount)} columns ·{' '}
            {tabular
              ? `${tabular.engineLabel} preview`
              : `${formatBytes(result.decodedBytes)} requested`}{' '}
            · {formatDuration(durationMs)}
            {result.clamped ? ' · end clamped to file' : ''}
          </span>
        )}
        {copyState !== 'idle' && (
          <span className={copyState === 'copied' ? 'copy-ok' : 'inline-error'}>
            {copyState === 'copied' ? 'Copied to clipboard.' : 'Clipboard write failed.'}
          </span>
        )}
      </div>

      <div className={`grid-shell${status === 'loading' && result ? ' is-refreshing' : ''}`}>
        <div
          ref={scrollRef}
          className="data-grid-viewport"
          tabIndex={0}
          role="grid"
          aria-label="Dataset preview"
          aria-rowcount={rowCountKnown ? effectiveTotalRows : undefined}
          aria-colcount={visibleColumns.length + 1}
          onKeyDown={onGridKeyDown}
        >
          <div className="data-grid-inner" style={{ minWidth: totalWidth }}>
            <div className="data-grid-header" style={{ gridTemplateColumns: gridTemplate }} role="row">
              <div className="grid-header-cell row-number" role="columnheader">
                #
              </div>
              {visibleColumns.map(column => (
                <div
                  className="grid-header-cell"
                  key={column.name}
                  role="columnheader"
                  title={`${column.name}${column.logicalType ? ` · ${column.logicalType}` : ''}${column.warning ? `\n${column.warning}` : ''}`}
                >
                  <span className="column-name">{column.name}</span>
                  <span className="column-type">
                    {column.logicalType ?? column.physicalType ?? 'group'}
                    {column.warning ? ' ⚠' : ''}
                  </span>
                </div>
              ))}
            </div>

            {!result && status === 'loading' && (
              <div className="grid-empty" role="row">
                <div className="skeleton-lines" aria-hidden="true">
                  <span /><span /><span /><span /><span />
                </div>
                <p className="muted">
                  {tabular
                    ? 'Querying the selected columns and page…'
                    : 'Reading the footer and selected data ranges…'}
                </p>
              </div>
            )}

            {result && result.rows.length === 0 && (
              <div className="grid-empty" role="row">
                <p className="muted">No rows at this offset.</p>
              </div>
            )}

            {result && result.rows.length > 0 && (
              <div
                className="virtual-body"
                style={{ height: `${rowVirtualizer.getTotalSize()}px` } as CSSProperties}
              >
                {rowVirtualizer.getVirtualItems().map(virtualRow => {
                  const tableRow = table.getRowModel().rows[virtualRow.index]
                  if (!tableRow) return null
                  const original = tableRow.original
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
                      <div
                        className="grid-cell row-number"
                        role="gridcell"
                      >
                        {formatCount(original.rowIndex)}
                      </div>
                      {visibleColumns.map((column, columnIndex) => {
                        const cell = original.cells[column.name] ?? { kind: 'null' }
                        const key = cellKey(original.rowIndex, column.name)
                        const isSelected = selection.has(key)
                        const isActive =
                          activeCell?.row === original.rowIndex && activeCell.column === columnIndex
                        return (
                          <div
                            // Dynamic cell identity is required for grid keyboard focus.
                            key={column.name}
                            role="gridcell"
                            data-cell={`${original.rowIndex}:${columnIndex}`}
                            tabIndex={isActive ? 0 : -1}
                            aria-selected={isSelected}
                            className={`grid-cell cell-${cell.kind}${isSelected ? ' is-selected' : ''}`}
                            onClick={event =>
                              toggleSelection(original.rowIndex, columnIndex, event)
                            }
                            onDoubleClick={() => {
                              if ('detail' in cell && cell.detail) {
                                setInspected({
                                  cell,
                                  column: column.name,
                                  rowIndex: original.rowIndex,
                                })
                              }
                            }}
                            onFocus={() => setActiveCell({ row: original.rowIndex, column: columnIndex })}
                            title={
                              cell.kind === 'null'
                                ? 'NULL'
                                : cell.copyValue.slice(0, 500)
                            }
                          >
                            {cell.kind === 'null' ? (
                              <span className="null-value" aria-label="null value">
                                NULL
                              </span>
                            ) : (
                              <span className="cell-text">{cell.text}</span>
                            )}
                            {'detail' in cell && cell.detail && (
                              <button
                                type="button"
                                className="inspect-button"
                                tabIndex={-1}
                                aria-label={`Inspect ${column.name} at row ${original.rowIndex + 1}`}
                                onClick={event => {
                                  event.stopPropagation()
                                  setInspected({
                                    cell,
                                    column: column.name,
                                    rowIndex: original.rowIndex,
                                  })
                                }}
                              >
                                Inspect
                              </button>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
        {status === 'loading' && result && (
          <div className="grid-loading-overlay" aria-hidden="true">
            <span className="spinner" />{' '}
            {tabular ? 'Reading preview rows…' : 'Reading selected ranges…'}
          </div>
        )}
      </div>

      <p className="small muted">
        Cells are rendered as text, never HTML. Select cells and press Ctrl/Cmd+C to copy. Click
        Inspect on nested or binary values to view a bounded text representation.
      </p>

      {inspected && (
        <DetailDialog
          cell={inspected.cell}
          column={inspected.column}
          rowIndex={inspected.rowIndex}
          onClose={() => setInspected(null)}
        />
      )}
    </div>
  )
}

function ColumnPicker({
  columns,
  selected,
  max,
  onApply,
}: {
  columns: Array<{ name: string; type: string }>
  selected: string[]
  max: number
  onApply: (columns: string[]) => void
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<string[]>(selected)
  const [search, setSearch] = useState('')
  const visible = columns.filter(column =>
    column.name.toLowerCase().includes(search.toLowerCase()),
  )
  const toggle = (name: string) => {
    setDraft(current =>
      current.includes(name) ? current.filter(item => item !== name) : [...current, name],
    )
  }
  return (
    <details
      className="column-picker"
      ref={detailsRef}
      open={open}
      onToggle={event => {
        const nextOpen = (event.target as HTMLDetailsElement).open
        setOpen(nextOpen)
        if (nextOpen) setDraft(selected)
      }}
    >
      <summary className="button button-secondary">
        Columns <span className="count-pill">{selected.length}/{columns.length}</span>
        <ChevronIcon width={14} height={14} />
      </summary>
      <div className="column-picker-popover">
        <div className="column-picker-head">
          <strong>Select columns</strong>
          <span className="muted small">Up to {max}</span>
        </div>
        <input
          type="search"
          placeholder="Filter columns"
          value={search}
          onChange={event => setSearch(event.target.value)}
          aria-label="Filter columns"
        />
        <div className="column-list">
          {visible.map(column => (
            <label key={column.name} className="column-option">
              <input
                type="checkbox"
                checked={draft.includes(column.name)}
                onChange={() => toggle(column.name)}
              />
              <span className="column-option-name">{column.name}</span>
              <span className="column-option-type">{column.type}</span>
            </label>
          ))}
          {visible.length === 0 && <p className="muted small">No matching columns.</p>}
        </div>
        {draft.length > max && (
          <p className="inline-error small">Select at most {max} columns.</p>
        )}
        {draft.length === 0 && <p className="inline-error small">Select at least one column.</p>}
        <div className="column-picker-actions">
          <button
            type="button"
            className="button button-quiet"
            onClick={() => setDraft(columns.slice(0, max).map(column => column.name))}
          >
            Select first {max}
          </button>
          <button type="button" className="button button-quiet" onClick={() => setDraft([])}>
            Clear
          </button>
          <button
            type="button"
            className="button button-primary"
            disabled={draft.length < 1 || draft.length > max}
            onClick={() => {
              onApply(columns.map(column => column.name).filter(name => draft.includes(name)))
              detailsRef.current?.removeAttribute('open')
            }}
          >
            Apply
          </button>
        </div>
      </div>
    </details>
  )
}

function DetailDialog({
  cell,
  column,
  rowIndex,
  onClose,
}: {
  cell: Cell
  column: string
  rowIndex: number
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const onCloseRef = useRef(onClose)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const detail = 'detail' in cell && cell.detail ? cell.detail : cell.kind === 'null' ? 'NULL' : cell.copyValue

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.showModal()
    const handleClose = () => onCloseRef.current()
    dialog.addEventListener('close', handleClose)
    return () => {
      dialog.removeEventListener('close', handleClose)
      if (dialog.open) dialog.close()
    }
  }, [])

  const copy = async () => {
    const ok = await copyText(detail)
    setCopyState(ok ? 'copied' : 'failed')
    setTimeout(() => setCopyState('idle'), 2000)
  }

  return (
    <dialog ref={dialogRef} className="modal" aria-labelledby="inspect-title">
      <div className="modal-head">
        <div>
          <p className="eyebrow">Value inspection</p>
          <h3 id="inspect-title">
            {column} <span className="muted">· row {formatCount(rowIndex)}</span>
          </h3>
        </div>
        <button type="button" className="icon-button" onClick={() => dialogRef.current?.close()} aria-label="Close">
          <CloseIcon />
        </button>
      </div>
      <pre className="cell-detail">{detail}</pre>
      <div className="modal-actions">
        <button type="button" className="button button-secondary" onClick={() => void copy()}>
          <CopyIcon width={15} height={15} /> Copy value
        </button>
        {copyState === 'copied' && <span className="copy-ok">Copied.</span>}
        {copyState === 'failed' && <span className="inline-error">Copy failed.</span>}
        <button type="button" className="button button-primary" onClick={() => dialogRef.current?.close()}>
          Close
        </button>
      </div>
    </dialog>
  )
}
