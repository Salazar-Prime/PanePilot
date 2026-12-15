import { useState } from 'react'
import { Columns2, Focus, History, LayoutPanelLeft, ListChecks, MessageSquareText, PanelRightClose, Sparkles } from 'lucide-react'

export type LatexMode = 'desk' | 'proof' | 'focus' | 'review'
export type LatexTool = 'chat' | 'comments' | 'edits' | 'review'

const modes = [
  ['desk', 'Quiet Desk', LayoutPanelLeft],
  ['proof', 'Proof Split', Columns2],
  ['focus', 'Focus', Focus],
  ['review', 'Review', ListChecks]
] as const

// The layout is local to this pane. A temporary reading layout must never
// overwrite the user's preferred map or writing-chat visibility.
export function useLatexDesk(chatHidden: boolean, setHidden: (hidden: boolean) => void, openPdf: () => void) {
  const [mode, setMode] = useState<LatexMode>('desk')
  const [temporary, setTemporary] = useState<LatexTool | null>(null)
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  const tool = temporary ?? (mode === 'desk' && !chatHidden ? 'chat' : null)

  function choose(next: LatexMode) {
    if (next === 'proof') openPdf()
    setMode(next)
    setTemporary(next === 'review' ? 'review' : null)
  }

  function show(next: LatexTool) {
    if (next === 'chat' && mode === 'desk') {
      setHidden(false)
      setTemporary(null)
    } else setTemporary(next)
  }

  function hide() {
    if (mode === 'review') choose('desk')
    else {
      if (mode === 'desk') setHidden(true)
      setTemporary(null)
    }
  }

  return { mode, choose, tool, show, hide, target, setTarget }
}

export type LatexDesk = ReturnType<typeof useLatexDesk>

export function LatexModes({ desk }: { desk: LatexDesk }) {
  return (
    <div role="group" aria-label="Manuscript layout" className="latex-modes">
      {modes.map(([id, label, Icon]) =>
        <button key={id} type="button" title={label} aria-label={label}
          aria-pressed={desk.mode === id} onClick={() => desk.choose(id)}>
          <Icon size={15} /><span>{label}</span>
        </button>)}
    </div>
  )
}

export function LatexTools({ tool, onShow, onHide, edits, comments }: {
  tool: LatexTool | null
  onShow(tool: LatexTool): void
  onHide?(): void
  edits: number
  comments: number
}) {
  return (
    <div className="latex-tools" role="group" aria-label="Writing tools">
      <button aria-pressed={tool === 'chat'} onClick={() => onShow('chat')} title="Writing chat">
        <Sparkles size={14} /><span>Chat</span>
      </button>
      <button className="latex-comments-toggle" aria-pressed={tool === 'comments'} onClick={() => onShow('comments')}
        title={`Comments (${comments})`} aria-label="Comments">
        <MessageSquareText size={14} /><span>Comments</span>
      </button>
      <button className="latex-inline-chat-button" aria-pressed={tool === 'edits'} onClick={() => onShow('edits')}
        title={`Edits (${edits})`} aria-label="Edits">
        <History size={14} /><span>Edits{edits ? ` ${edits}` : ''}</span>
      </button>
      {onHide && <button className="latex-tools-hide" title="Hide writing tools" aria-label="Hide writing tools" onClick={onHide}>
        <PanelRightClose size={15} />
      </button>}
    </div>
  )
}
