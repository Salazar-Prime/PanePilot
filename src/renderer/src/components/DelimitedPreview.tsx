import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { ArrowDown, ArrowUp, Check, Copy, Search, TriangleAlert, X } from 'lucide-react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { delimiterForPath } from '@shared/delimited'
import { columnName, rectangle, type Cell, type TablePage, type TableQuery, type TableSummary } from '../lib/delimitedData'
import { createDelimitedWorker, type DelimitedRequest, type DelimitedResponse } from '../lib/delimitedWorker'

const ROW = 28
const HEADER = 34
const GUTTER = 62
const format = new Intl.NumberFormat()
type Selection = { anchor: Cell; focus: Cell }
type Props = { path: string; content: string; truncated: boolean }

export default function DelimitedPreview({ path, content, truncated }: Props) {
  const grid = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const worker = useRef<Worker | null>(null)
  const revision = useRef(0)
  const [snapshot, setSnapshot] = useState<{ summary: TableSummary; revision: number }>()
  const [page, setPage] = useState<TablePage>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [term, setTerm] = useState('')
  const [query, setQuery] = useState<TableQuery>({ search: '', sort: null, header: true })
  const [selection, setSelection] = useState<Selection>()
  const dragging = useRef(false)
  const summary = snapshot?.summary
  const count = summary?.count ?? 0
  const columns = summary?.headings.length ?? 0
  const bounds = selection && rectangle(selection.anchor, selection.focus)
  const send = (request: DelimitedRequest) => worker.current?.postMessage(request)

  useEffect(() => {
    setSnapshot(undefined)
    setPage(undefined)
    setError('')
    let instance: Worker
    try { instance = createDelimitedWorker() } catch {
      setError('Table preview is unavailable. Switch to Source to view the file.')
      return
    }
    worker.current = instance
    instance.onmessage = ({ data }: MessageEvent<DelimitedResponse>) => {
      if (instance !== worker.current || ('revision' in data && data.revision !== revision.current)) return
      switch (data.type) {
        case 'summary':
          setSnapshot(data)
          setSelection(undefined)
          setPage(undefined)
          if (grid.current) grid.current.scrollTop = 0
          break
        case 'page': setPage(data.page); break
        case 'copy':
          void window.projectConsole.system.copyText(data.text).then(
            () => setNotice('Copied'), () => setNotice('Could not copy selection'))
          break
        case 'error':
          if (data.copying) setNotice(data.message)
          else setError(data.message)
          break
      }
    }
    instance.onerror = () => setError('Could not read this table. Switch to Source to inspect the file.')
    send({ type: 'load', content, delimiter: delimiterForPath(path), truncated })
    return () => {
      worker.current = null
      instance.terminate()
    }
  }, [path, content, truncated])

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(current =>
      current.search === term ? current : { ...current, search: term }), 150)
    return () => clearTimeout(timer)
  }, [term])

  useEffect(() => {
    setSelection(undefined)
    setNotice('')
    send({ type: 'query', revision: ++revision.current, query })
  }, [path, content, truncated, query])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 2000)
    return () => clearTimeout(timer)
  }, [notice])

  const vertical = useVirtualizer({ getScrollElement: () => grid.current, count, estimateSize: () => ROW,
    paddingStart: HEADER, scrollPaddingStart: HEADER, overscan: 8 })
  const horizontal = useVirtualizer({ getScrollElement: () => grid.current, count: columns, horizontal: true,
    estimateSize: index => summary?.widths[index] ?? 120,
    paddingStart: GUTTER, scrollPaddingStart: GUTTER, overscan: 2 })
  const visibleRows = vertical.getVirtualItems()
  const visibleColumns = horizontal.getVirtualItems()
  // Overlap neighboring pages so a slow scroll reuses data between worker messages.
  const top = Math.max(0, Math.floor((visibleRows[0]?.index ?? 0) / 64) * 64 - 32)
  const bottom = Math.min(count - 1, Math.ceil(((visibleRows.at(-1)?.index ?? 0) + 1) / 64) * 64 + 32)
  const left = Math.max(0, Math.floor((visibleColumns[0]?.index ?? 0) / 12) * 12 - 4)
  const right = Math.min(columns - 1, Math.ceil(((visibleColumns.at(-1)?.index ?? 0) + 1) / 12) * 12 + 4)
  useEffect(() => {
    if (!snapshot || snapshot.revision !== revision.current || !count) return
    send({ type: 'page', revision: snapshot.revision, bounds: { top, bottom, left, right } })
  }, [snapshot, count, top, bottom, left, right])

  function select(cell: Cell, extend: boolean) {
    setSelection(previous => ({ anchor: extend && previous ? previous.anchor : cell, focus: cell }))
    setNotice('')
  }

  function copy() {
    if (bounds && snapshot) send({ type: 'copy', revision: snapshot.revision, bounds })
  }

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    const primary = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    if (primary && key === 'f') {
      event.preventDefault()
      search.current?.select()
      return
    }
    if (!count || !columns) return
    if (primary && key === 'c' && selection) {
      event.preventDefault()
      copy()
      return
    }
    if (primary && key === 'a') {
      event.preventDefault()
      setSelection({ anchor: { row: 0, column: 0 }, focus: { row: count - 1, column: columns - 1 } })
      return
    }
    if (event.key === 'Escape') { setSelection(undefined); return }
    if (primary || event.altKey) return
    let { row, column } = selection?.focus ?? { row: 0, column: 0 }
    switch (event.key) {
      case 'ArrowUp': row--; break
      case 'ArrowDown': row++; break
      case 'ArrowLeft': column--; break
      case 'ArrowRight': column++; break
      case 'Home': column = 0; break
      case 'End': column = columns - 1; break
      default: return
    }
    event.preventDefault()
    row = Math.max(0, Math.min(count - 1, row))
    column = Math.max(0, Math.min(columns - 1, column))
    select({ row, column }, event.shiftKey)
    horizontal.scrollToIndex(column)
    vertical.scrollToIndex(row)
  }

  function resize(event: PointerEvent<HTMLElement>, index: number, size: number) {
    if (event.button !== 0) return
    event.preventDefault()
    const handle = event.currentTarget
    const start = event.clientX
    handle.setPointerCapture(event.pointerId)
    handle.onpointermove = move => horizontal.resizeItem(index, Math.min(900, Math.max(84, size + move.clientX - start)))
    handle.onlostpointercapture = () => { handle.onpointermove = null }
  }

  if (error) return <div className="preview-empty" role="alert">{error}</div>
  if (!summary) return <div className="preview-empty" role="status">Reading table…</div>
  const focusedRow = page && selection && page.rows[selection.focus.row - page.top]
  const value = focusedRow && page && selection ? focusedRow.cells[selection.focus.column - page.left] : undefined
  const rangeSize = bounds ? (bounds.right - bounds.left + 1) * (bounds.bottom - bounds.top + 1) : 0
  return <section className="csv-preview" aria-label="Delimited file preview">
    <div className="csv-tools">
      <div className="csv-search">
        <Search size={13} />
        <input ref={search} aria-label="Filter rows" placeholder="Filter rows" value={term}
          onChange={e => setTerm(e.target.value)} onKeyDown={e => {
            if (e.key === 'Escape') { setTerm(''); grid.current?.focus() }
            if (e.key === 'Enter') grid.current?.focus()
          }} />
        {term && <button aria-label="Clear filter" onClick={() => setTerm('')}><X size={12} /></button>}
      </div>
      <label><input type="checkbox" checked={query.header}
        onChange={() => setQuery({ ...query, header: !query.header })} />First row as header</label>
      {summary.issues > 0 && <span className="csv-warning" title="Malformed quotes or a different number of fields than the first row">
        <TriangleAlert size={13} />{format.format(summary.issues)} irregular {summary.issues === 1 ? 'row' : 'rows'}
      </span>}
    </div>
    {summary.limited && <div className="csv-limit" role="status">Table density limit reached. Only the first complete rows are shown. Use Source to inspect the rest.</div>}
    <div className="csv-grid" role="grid" tabIndex={0} ref={grid} aria-label={path} aria-readonly="true"
      aria-rowcount={count + 1} aria-colcount={columns + 1} aria-multiselectable="true"
      onKeyDown={handleKey} onCopy={event => { if (selection) { event.preventDefault(); copy() } }}
      onPointerUp={() => { dragging.current = false }} onPointerCancel={() => { dragging.current = false }}>
      <div className="csv-sheet" style={{ width: horizontal.getTotalSize(), height: vertical.getTotalSize() }}>
        <div role="row" aria-rowindex={1} className="csv-head">
          <div role="columnheader" className="csv-index" style={{ width: GUTTER }}>#</div>
          {visibleColumns.map(({ index, start, size }) => {
            const sort = query.sort?.column === index ? query.sort.direction : null
            const heading = summary.headings[index]
            const letter = columnName(index)
            return <div key={index} role="columnheader" aria-colindex={index + 2}
              className={'csv-column csv-ink-' + index % 6} style={{ left: start, width: size }}
              aria-sort={sort === 1 ? 'ascending' : sort === -1 ? 'descending' : 'none'}>
              <button title={heading || letter} onClick={() => setQuery({ ...query,
                sort: sort === -1 ? null : { column: index, direction: sort === 1 ? -1 : 1 } })}>
                <b>{letter}</b><span>{heading}</span>
                {sort === 1 ? <ArrowUp size={13} /> : sort === -1 ? <ArrowDown size={13} /> : null}
              </button>
              <span role="separator" tabIndex={0} aria-orientation="vertical" aria-label={'Resize column ' + letter}
                aria-valuenow={size} aria-valuemin={84} aria-valuemax={900}
                onKeyDown={e => {
                  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
                  e.preventDefault()
                  e.stopPropagation()
                  horizontal.resizeItem(index, Math.max(84, Math.min(900, size + (e.key === 'ArrowRight' ? 12 : -12))))
                }}
                onPointerDown={e => resize(e, index, size)} />
            </div>
          })}
        </div>
        {visibleRows.map(({ index: row, start }) => {
          const record = page?.rows[row - page.top]
          if (!record || !page) return null
          return <div role="row" aria-rowindex={row + 2} key={row} className="csv-row" style={{ top: start, height: ROW }}>
            <div role="rowheader" style={{ width: GUTTER }} className={'csv-index' + (record.issue ? ' csv-issue' : '')}
              title={record.issue ? 'Malformed quotes or unexpected field count' : undefined}>
              {record.issue && <TriangleAlert size={11} />}{record.number}
            </div>
            {visibleColumns.map(({ index: column, start: x, size }) => {
              const cell = record.cells[column - page.left] ?? ''
              const selected = !!bounds && row >= bounds.top && row <= bounds.bottom && column >= bounds.left && column <= bounds.right
              const active = selection?.focus.row === row && selection.focus.column === column
              return <div key={column} role="gridcell" aria-colindex={column + 2} aria-selected={selected}
                className={'csv-cell csv-ink-' + column % 6 + (active ? ' csv-focus' : '')} style={{ left: x, width: size }}
                title={cell} onPointerDown={e => {
                  if (e.button !== 0) return
                  e.preventDefault()
                  grid.current?.focus({ preventScroll: true })
                  dragging.current = true
                  select({ row, column }, e.shiftKey)
                }} onPointerEnter={e => {
                  if (e.buttons !== 1) dragging.current = false
                  if (dragging.current) select({ row, column }, true)
                }}>{cell}</div>
            })}
          </div>
        })}
      </div>
      {!count && <p className="csv-empty">{query.search ? 'No matching rows' : columns ? 'No data rows' : 'No complete rows'}</p>}
    </div>
    <div className="csv-footer">
      <span>{query.search && format.format(count) + ' of '}{format.format(summary.total)} {summary.total === 1 ? 'row' : 'rows'} × {format.format(columns)} {columns === 1 ? 'column' : 'columns'}</span>
      {selection && <>
        <strong>{rangeSize > 1 ? format.format(rangeSize) + ' cells' : focusedRow && columnName(selection.focus.column) + focusedRow.number}</strong>
        <span className="csv-value" title={value}>{rangeSize === 1 ? value : ''}</span>
        <button onClick={copy} title="Copy selected cells" aria-label="Copy selected cells">
          {notice === 'Copied' ? <Check size={13} /> : <Copy size={13} />}<span role="status">{notice || 'Copy'}</span>
        </button>
      </>}
    </div>
  </section>
}
