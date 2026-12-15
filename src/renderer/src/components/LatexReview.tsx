import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, Crosshair, RotateCcw, Trash2, X } from 'lucide-react'
import type { LatexComment, LatexInlineEditHistory } from '@shared/types'
import type { ReviewItem } from '../lib/latexReview'

interface Props {
  items: ReviewItem[]
  editsOnly: boolean
  selected: string | null
  onSelect(item: ReviewItem): void
  onClose(): void
  busyId: string | null
  error: string
  onRollback(edit: LatexInlineEditHistory): Promise<void>
  onDeleteEdit(edit: LatexInlineEditHistory): Promise<void>
  onDeleteComment(comment: LatexComment): Promise<void>
}

function statusLabel(status: LatexInlineEditHistory['status']) {
  if (status === 'rolled-back') return 'Rolled back'
  return status.charAt(0).toUpperCase() + status.slice(1)
}

function EditDetail({ edit, busy, onRollback, onDeleteEdit }:
  Pick<Props, 'onRollback' | 'onDeleteEdit'> & { edit: LatexInlineEditHistory; busy: boolean }) {
  return (
    <div className="latex-inline-history-detail">
      <div className="latex-inline-revision-pair">
        <section>
          <span>Before</span>
          <p>{edit.originalText}</p>
        </section>
        <section>
          <span>After</span>
          <p>{edit.replacementText ?? 'No replacement was applied.'}</p>
        </section>
      </div>
      {edit.modelOutput && (
        <section className="latex-inline-model-note">
          <span>Codex note</span>
          <p>{edit.modelOutput}</p>
        </section>
      )}
      {edit.error && (
        <p className="latex-inline-item-error">{edit.error}</p>
      )}
      <footer>
        {edit.status === 'applied' && (
          <button
            type="button"
            onClick={() => void onRollback(edit)}
            disabled={busy}
          >
            <RotateCcw size={12} />
            Restore original
          </button>
        )}
        <button
          type="button"
          className="delete"
          onClick={() => void onDeleteEdit(edit)}
          disabled={busy || edit.status === 'running'}
        >
          <Trash2 size={12} />
          Delete history
        </button>
      </footer>
    </div>
  )
}

export function LatexReview({ items, editsOnly, selected, onSelect, onClose, busyId, error,
  onRollback, onDeleteEdit, onDeleteComment }: Props) {
  const [filter, setFilter] = useState<'all' | 'comment' | 'edit'>('all')
  const [expanded, setExpanded] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const rows = items.filter(item => filter === 'all' || item.kind === filter)
  const index = rows.findIndex(item => item.key === selected)
  useEffect(() => {
    if (!selected || editsOnly) return
    const item = items.find(row => row.key === selected)
    if (item && filter !== 'all' && filter !== item.kind) setFilter('all')
    setExpanded(selected)
  }, [selected, editsOnly])
  useEffect(() => {
    if (!editsOnly) list.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' })
  }, [selected, filter, editsOnly, expanded])

  function step(direction: number) {
    const next = index < 0 ? direction > 0 ? 0 : rows.length - 1 : (index + direction + rows.length) % rows.length
    if (rows[next]) onSelect(rows[next])
  }

  return <section className="latex-review" aria-label={editsOnly ? 'Inline editorial history' : 'Manuscript review'}>
    <header>
      <strong>{editsOnly ? 'Inline edits' : 'Review'} <small>{rows.length}</small></strong>
      {!editsOnly && <>
        <button title="Previous annotation" disabled={!rows.length} onClick={() => step(-1)}><ChevronLeft size={15} /></button>
        <button title="Next annotation" disabled={!rows.length} onClick={() => step(1)}><ChevronRight size={15} /></button>
      </>}
      <button aria-label={editsOnly ? 'Close editorial history' : 'Close review'} onClick={onClose}><X size={14} /></button>
    </header>
    {!editsOnly && <div className="latex-review-filter">
      {(['all', 'comment', 'edit'] as const).map(value =>
        <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>
          {value === 'all' ? 'All' : value === 'comment' ? 'Comments' : 'Edits'}{' '}
          {value === 'all' ? items.length : items.filter(row => row.kind === value).length}
        </button>)}
    </div>}
    {error && <p className="latex-inline-history-error" role="alert">{error}</p>}
    <div className="latex-review-list" ref={list}>
      {!rows.length && <p className="latex-review-empty">Select text in the manuscript and choose {editsOnly ? 'Edit' : 'Comment or Edit'} to add a review item.</p>}
      {rows.map(item => {
        const edit = item.kind === 'edit' ? item.edit : null
        const note = item.kind === 'comment' ? item.note : null
        const open = item.key === expanded
        return (
          <article key={item.key} className={`latex-review-entry ${item.kind} ${edit ? 'latex-inline-history-pill ' + edit.status : ''}`}
            aria-current={!editsOnly && item.key === selected}>
            <button className="latex-inline-history-summary" aria-expanded={open} onClick={() => {
              setExpanded(open ? null : item.key)
              if (!editsOnly && item.key !== selected) onSelect(item)
            }}>
              <span><b>{item.number}</b>{edit ? 'Inline edit' : 'Comment'}
                <small title={item.path}>{item.path} · L{item.line}</small><ChevronDown size={13} /></span>
              <strong>{edit?.instruction ?? note?.body}</strong>
              {edit && <small>{statusLabel(edit.status)} · {new Date(edit.createdAt).toLocaleString()}</small>}
              {note && <small>“{note.selectedText}”</small>}
            </button>
            {open && <>
              {(!edit || edit.status === 'applied') && <button className="latex-review-locate" onClick={() => onSelect(item)}>
                <Crosshair size={13} /> View selection
              </button>}
              {note && <button className="latex-review-delete" aria-label="Delete comment" onClick={() => void onDeleteComment(note)}><Trash2 size={13} /> Delete</button>}
              {edit && <EditDetail edit={edit} busy={busyId != null} onRollback={onRollback} onDeleteEdit={onDeleteEdit} />}
            </>}
          </article>
        )
      })}
    </div>
  </section>
}
