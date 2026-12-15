import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { Compartment, EditorSelection, EditorState, StateEffect, StateField, type Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, drawSelection, dropCursor, highlightActiveLine,
  highlightActiveLineGutter, hoverTooltip, keymap, lineNumbers, showTooltip, type Tooltip, type DecorationSet } from '@codemirror/view'
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit } from '@codemirror/language'
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import type { FilePreview } from '@shared/types'
import { monaco } from '../lib/monaco'
import { releaseEditorModel, retainEditorModel, recordEditorSave } from '../lib/ManagedEditor'
import type { LatexEditorAction, LatexEditorHandle, ReviewMark } from '../lib/latexEditorAdapter'
import { latexCodeMirrorCompletions, latexCodeMirrorHighlighting, latexCodeMirrorLanguage,
  latexEnvironmentFolding } from '../lib/latexCodeMirrorLanguage'
import { useModalEscape } from '../lib/modalEscape'
import { latexMathAt } from '../lib/latexMath'
import type { LatexCompletionIndex } from '@shared/latexIntelligence'

interface Props {
  path: string
  value: string
  savedValue: string
  readOnly: boolean
  onChange(value: string): void
  onSave(): void
  onMount(editor: LatexEditorHandle): void
  graphicPreview(line: string, column: number): Promise<{ path: string; preview: FilePreview } | null>
  openGraphic(path: string): void
  references?: LatexCompletionIndex
}

const setMathTooltip = StateEffect.define<Tooltip | null>()
const keyboardMath = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setMathTooltip)) return effect.value
    return transaction.docChanged || transaction.selection ? null : value
  },
  provide: (field) => showTooltip.from(field)
})

const replaceDecorations = StateEffect.define<DecorationSet>()
const decorations = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(replaceDecorations)) return effect.value
    return value.map(transaction.changes)
  },
  provide: (field) => EditorView.decorations.from(field)
})

const setReview = StateEffect.define<DecorationSet>()
const reviewLayer = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setReview)) return effect.value
    return value.map(transaction.changes)
  },
  provide: field => EditorView.decorations.from(field)
})

// UI only: a struck-out original must never enter the source, clipboard
// selection, undo stack or a save. The complete pair lives in the inspector.
class ReviewWidget extends WidgetType {
  constructor(private mark: ReviewMark) { super() }
  toDOM() {
    const { number, selected, before, reveal } = this.mark
    const node = document.createElement('span')
    node.className = 'latex-review-tag ' + (before == null ? 'comment' : 'edit')
    const pin = document.createElement('button')
    pin.type = 'button'
    pin.textContent = String(number)
    pin.title = `Review ${before == null ? 'comment' : 'edit'} ${number}`
    pin.setAttribute('aria-label', pin.title)
    pin.setAttribute('aria-pressed', String(selected))
    pin.onmousedown = event => event.preventDefault()
    pin.onclick = reveal
    node.append(pin)
    if (before) {
      const removed = document.createElement('del')
      removed.textContent = before.length > 64 ? before.slice(0, 63) + '…' : before
      removed.title = before
      node.append(removed)
    }
    return node
  }
}

class DeletedSourceWidget extends WidgetType {
  constructor(private node: HTMLElement) { super() }
  toDOM() { return this.node }
  eq(other: DeletedSourceWidget) { return this.node === other.node }
}

const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: '#0a0c11', color: '#d7dae2', fontSize: '12px' },
  '.cm-scroller': { overflow: 'auto', fontFamily: '"SFMono-Regular", "Cascadia Code", monospace', lineHeight: '20px' },
  '.cm-content': { padding: '17px 0', caretColor: '#a8b5ff', minHeight: '100%' },
  '.cm-line': { padding: '0 12px' },
  '.cm-gutters': { background: '#0a0c11', color: '#434a57', border: 'none', paddingRight: '5px' },
  '.cm-activeLineGutter': { background: '#12151d', color: '#929baa' },
  '.cm-activeLine': { backgroundColor: '#12151d' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: '#5368c444' },
  '.cm-cursor': { borderLeftColor: '#a8b5ff' },
  '&.cm-focused': { outline: 'none' },
  '.cm-tooltip': { background: '#151923', color: '#d7dae2', border: '1px solid #303848', borderRadius: '7px' },
  '.cm-tooltip-autocomplete > ul': { fontFamily: 'inherit', fontSize: '11px', maxHeight: '240px' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { background: '#303951', color: '#edf0ff' },
  '.cm-panels': { background: '#141822', color: '#cbd0dc' },
  '.cm-search input': { background: '#0a0c11', color: '#d7dae2', border: '1px solid #303848' },
  '.cm-foldPlaceholder': { background: '#242b3b', borderColor: '#353f57', color: '#9aa9ff' }
}, { dark: true })

/** The visible editor is CodeMirror; the shared Monaco *text model* retains the
 * draft ownership, guards, tracked ranges and undo stack across panes.
 * Edits are applied as ranges rather than whole-document replacements per key. */
export function CodeMirrorLatexEditor(props: Props) {
  return <CodeMirrorDocument key={props.path} {...props} />
}

function CodeMirrorDocument(props: Props) {
  const container = useRef<HTMLDivElement>(null)
  const live = useRef(props)
  live.current = props
  const instance = useRef<{ view: EditorView; model: monaco.editor.ITextModel; handle: LatexEditorHandle } | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const readonly = useRef(new Compartment())
  const previousSaved = useRef(props.savedValue)
  const adoptedValue = useRef<{ previous: string; value: string } | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; actions: LatexEditorAction[] } | null>(null)
  useModalEscape(() => { setMenu(null); instance.current?.view.focus() }, menu != null)

  useLayoutEffect(() => {
    if (!container.current) return
    const owner = {}
    const uri = monaco.Uri.parse(props.path)
    const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(props.value, 'latex', uri)
    retainEditorModel(props.path, model, props.savedValue, props.value, owner)
    if (model.getValue() !== props.value) adoptedValue.current = { previous: props.value, value: model.getValue() }
    let disposed = false
    let applyingModel = false
    let applyingView = false
    let decorationQueued = false
    let scrollRestoreRequest = 0
    const scrollRestoreKey = {}
    let undoBoundary: ReturnType<typeof setTimeout> | null = null
    let actionCounter = 0
    const zones = new Map<string, monaco.editor.IViewZone>()
    const collections = new Set<{ ids: string[] }>()
    const actions = new Map<string, LatexEditorAction>()
    let mathRequest = 0
    let mathPending = false
    const listeners = {
      selection: new Set<() => void>(),
      scroll: new Set<() => void>(), layout: new Set<() => void>()
    }
    const pendingEvents = new Set<keyof typeof listeners>()
    const emit = (kind: keyof typeof listeners) => {
      if (pendingEvents.has(kind)) return
      pendingEvents.add(kind)
      // Selection popovers and proofing cards measure layout. CodeMirror forbids
      // those reads while its update transaction is still being dispatched.
      queueMicrotask(() => {
        pendingEvents.delete(kind)
        if (!disposed) for (const listener of listeners[kind]) listener()
      })
    }
    const subscribe = (kind: keyof typeof listeners, listener: () => void) => {
      listeners[kind].add(listener)
      return { dispose() { listeners[kind].delete(listener) } }
    }
    const offset = (position: monaco.IPosition) => {
      const line = view.state.doc.line(Math.max(1, Math.min(view.state.doc.lines, position.lineNumber)))
      return Math.max(line.from, Math.min(line.to, line.from + position.column - 1))
    }
    const position = (at: number, doc = view.state.doc) => {
      const bounded = Math.max(0, Math.min(doc.length, at))
      const line = doc.lineAt(bounded)
      return { lineNumber: line.number, column: bounded - line.from + 1 }
    }
    const showMenu = (x: number, y: number) => {
      const selected = !view.state.selection.main.empty
      setMenu({ x: Math.max(8, Math.min(x, window.innerWidth - 240)),
        y: Math.max(8, Math.min(y, window.innerHeight - 130)),
        actions: [...actions.values()].filter((action) => action.precondition !== 'editorHasSelection' || selected) })
    }
    const save = () => {
      if (!view.state.readOnly) live.current.onSave()
      return true
    }
    const undo = (redo: boolean) => {
      if (view.state.readOnly) return false
      model.pushStackElement()
      if (redo) void model.redo()
      else void model.undo()
      return true
    }
    const mathTooltip = async (at: number): Promise<Tooltip | null> => {
      const version = model.getVersionId()
      const range = latexMathAt(view.state.doc.toString(), at)
      if (!range) return null
      const { renderLatexMathPreview } = await import('../lib/latexMathPreview')
      if (disposed || model.isDisposed() || version !== model.getVersionId()) return null
      return { pos: range.from, end: range.to, above: true, create: () => ({ dom: renderLatexMathPreview(range) }) }
    }
    const previewMath = () => {
      const request = ++mathRequest
      const at = view.state.selection.main.head
      mathPending = true
      void mathTooltip(at).then((tooltip) => {
        if (!disposed && request === mathRequest && at === view.state.selection.main.head) {
          mathPending = false
          view.dispatch({ effects: setMathTooltip.of(tooltip) })
        }
      }).catch(() => { if (request === mathRequest) mathPending = false })
    }
    actions.set('panepilot.latex.preview-math', { id: 'panepilot.latex.preview-math', label: 'Preview math at cursor', run: previewMath })
    const view = new EditorView({
      parent: container.current,
      state: EditorState.create({ doc: model.getValue(), extensions: [
        theme, decorations, reviewLayer, keyboardMath, latexCodeMirrorLanguage, latexCodeMirrorHighlighting,
        latexEnvironmentFolding, lineNumbers(), highlightActiveLineGutter(), highlightActiveLine(),
        drawSelection(), dropCursor(), bracketMatching(), indentOnInput(), indentUnit.of('  '),
        closeBrackets(), foldGutter(), EditorView.lineWrapping, highlightSelectionMatches(),
        autocompletion({ override: [(context) => latexCodeMirrorCompletions(context, () => live.current.references)], activateOnTyping: true }),
        readonly.current.of(EditorState.readOnly.of(props.readOnly)),
        EditorView.contentAttributes.of({ 'aria-label': 'LaTeX source editor', spellcheck: 'false' }),
        keymap.of([
          { key: 'Mod-s', run: save }, { mac: 'Ctrl-s', run: save },
          { key: 'Mod-z', run: () => undo(false) }, { key: 'Mod-Shift-z', run: () => undo(true) },
          { key: 'Mod-y', run: () => undo(true) },
          { key: 'Mod-Shift-m', run: () => { previewMath(); return true } },
          { key: 'Escape', run: () => {
            if (!view.state.field(keyboardMath) && !mathPending) return false
            mathRequest++; mathPending = false
            view.dispatch({ effects: setMathTooltip.of(null) }); return true
          } },
          ...closeBracketsKeymap, ...completionKeymap, ...searchKeymap, ...foldKeymap, ...defaultKeymap, indentWithTab
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged || update.selectionSet) { mathRequest++; mathPending = false }
          if (update.docChanged && !applyingModel) {
            const edits: monaco.editor.IIdentifiedSingleEditOperation[] = []
            update.changes.iterChanges((fromA, toA, fromB, toB) => {
              edits.push({ range: monaco.Range.fromPositions(position(fromA, update.startState.doc), position(toA, update.startState.doc)),
                text: update.state.sliceDoc(fromB, toB), forceMoveMarkers: true })
            })
            applyingView = true
            try {
              model.pushEditOperations([], edits, () => null)
              if (undoBoundary) clearTimeout(undoBoundary)
              undoBoundary = setTimeout(() => { if (!model.isDisposed()) model.pushStackElement() }, 500)
            } finally { applyingView = false }
          }
          if (update.selectionSet) emit('selection')
          if (update.geometryChanged) emit('layout')
        }),
        EditorView.domEventHandlers({
          scroll: () => { emit('scroll'); return false },
          pointerdown: () => { scrollRestoreRequest++; return false },
          wheel: () => { scrollRestoreRequest++; return false },
          blur: () => { if (!model.isDisposed()) model.pushStackElement(); return false },
          contextmenu: (event) => { event.preventDefault(); showMenu(event.clientX, event.clientY); return true },
          keydown: (event) => {
            scrollRestoreRequest++
            if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return false
            event.preventDefault()
            const rect = view.coordsAtPos(view.state.selection.main.head) ?? view.dom.getBoundingClientRect()
            showMenu(rect.left, rect.bottom)
            return true
          }
        }),
        hoverTooltip((_active, at) => mathTooltip(at), { hoverTime: 300 }),
        hoverTooltip(async (active, at) => {
          const version = model.getVersionId()
          const path = live.current.path
          const line = active.state.doc.lineAt(at)
          const graphic = await live.current.graphicPreview(line.text, at - line.from + 1)
          if (!graphic || disposed || path !== live.current.path || model.getVersionId() !== version) return null
          return { pos: at, above: true, create() {
            const dom = document.createElement('div')
            dom.className = 'latex-codemirror-graphic'
            const link = document.createElement('button')
            link.type = 'button'; link.textContent = `Open ${graphic.path} in Files`
            link.onclick = () => live.current.openGraphic(graphic.path)
            if (graphic.preview.imageDataUrl) {
              const image = document.createElement('img')
              image.src = graphic.preview.imageDataUrl; image.alt = graphic.path
              image.onclick = link.onclick
              dom.append(image)
            }
            dom.append(link)
            return { dom }
          } }
        }, { hoverTime: 300 })
      ] })
    })

    function refreshDecorations() {
      if (decorationQueued || disposed) return
      decorationQueued = true
      queueMicrotask(() => {
        decorationQueued = false
        if (disposed || model.isDisposed()) return
        const ranges: Range<Decoration>[] = []
        for (const id of [...collections].flatMap((collection) => collection.ids)) {
          const options = model.getDecorationOptions(id)
          const range = model.getDecorationRange(id)
          if (!options || !range) continue
          const className = options.className
          if (!className?.startsWith('latex-')) continue
          const from = offset(range.getStartPosition())
          const to = offset(range.getEndPosition())
          const line = view.state.doc.lineAt(from).from
          // Carry proof notes and change explanations over as plain text only.
          const hover = options.hoverMessage
          const attributes = hover && 'value' in hover ? { title: hover.value } : undefined
          const stripe = options.linesDecorationsClassName
          if (stripe) ranges.push(Decoration.line({ class: stripe }).range(line))
          if (options.isWholeLine) {
            ranges.push(Decoration.line({ class: className, attributes }).range(line))
          } else if (to > from) ranges.push(Decoration.mark({ class: className, attributes }).range(from, to))
        }
        for (const zone of zones.values()) {
          const line = Math.max(0, Math.min(view.state.doc.lines, zone.afterLineNumber))
          const at = line === 0 ? 0 : view.state.doc.line(line).to
          ranges.push(Decoration.widget({ widget: new DeletedSourceWidget(zone.domNode), block: true, side: 1 }).range(at))
        }
        view.dispatch({ effects: replaceDecorations.of(Decoration.set(ranges, true)) })
      })
    }

    const handle: LatexEditorHandle = {
      getModel: () => model,
      setReviewMarks: marks => {
        if (disposed || (!marks.length && !view.state.field(reviewLayer).size)) return
        const ranges: Range<Decoration>[] = []
        for (const mark of marks) {
          const from = offset(mark.from)
          const to = offset(mark.to)
          ranges.push(Decoration.widget({ widget: new ReviewWidget(mark), side: -1 }).range(from))
          if (mark.before != null && to > from) {
            ranges.push(Decoration.mark({ class: 'latex-review-added' }).range(from, to))
          }
          if (mark.selected) {
            ranges.push(Decoration.line({ class: 'latex-review-current' }).range(view.state.doc.lineAt(from).from))
          }
        }
        view.dispatch({ effects: setReview.of(Decoration.set(ranges, true)) })
      },
      getSelection: () => monaco.Selection.fromPositions(position(view.state.selection.main.anchor), position(view.state.selection.main.head)),
      setSelection: (range) => {
        const selection = 'startLineNumber' in range ? range : monaco.Selection.liftSelection(range)
        view.dispatch({ selection: EditorSelection.range(offset({ lineNumber: selection.startLineNumber, column: selection.startColumn }), offset({ lineNumber: selection.endLineNumber, column: selection.endColumn })) })
      },
      setPosition: (at) => view.dispatch({ selection: EditorSelection.cursor(offset(at)) }),
      getScrollTop: () => view.scrollDOM.scrollTop,
      getScrollLeft: () => view.scrollDOM.scrollLeft,
      setScrollPosition: (value) => {
        const request = ++scrollRestoreRequest
        const restore = () => {
          if (disposed || request !== scrollRestoreRequest) return
          if (value.scrollTop != null) view.scrollDOM.scrollTop = value.scrollTop
          if (value.scrollLeft != null) view.scrollDOM.scrollLeft = value.scrollLeft
        }
        restore()
        // Initial virtual height estimates change after fonts/layout measure.
        // Reapply against measured content, unless the user navigated meanwhile.
        // The microtask runs after CodeMirror's own final scroll anchoring.
        view.requestMeasure({ key: scrollRestoreKey, read: () => null, write: () => queueMicrotask(restore) })
      },
      focus: () => view.focus(), layout: () => view.requestMeasure(),
      getLayoutInfo: () => ({ width: view.dom.clientWidth, height: view.dom.clientHeight }),
      getScrolledVisiblePosition: (at) => {
        const rect = view.coordsAtPos(offset(at))
        const parent = view.dom.getBoundingClientRect()
        return rect ? { top: rect.top - parent.top, left: rect.left - parent.left, height: rect.bottom - rect.top } : null
      },
      revealLineInCenter: (line) => view.dispatch({ effects: EditorView.scrollIntoView(offset({ lineNumber: line, column: 1 }), { y: 'center' }) }),
      revealRangeInCenterIfOutsideViewport: (range) => view.dispatch({ effects: EditorView.scrollIntoView(offset({ lineNumber: range.startLineNumber, column: range.startColumn }), { y: 'nearest' }) }),
      createDecorationsCollection: (items) => {
        const collection = { ids: model.deltaDecorations([], items) }
        collections.add(collection)
        refreshDecorations()
        return { clear() {
          if (!model.isDisposed()) model.deltaDecorations(collection.ids, [])
          collections.delete(collection)
          refreshDecorations()
        } }
      },
      changeViewZones: (callback) => {
        callback({ addZone: (zone) => { const id = `cm-zone-${++actionCounter}`; zones.set(id, zone); return id }, removeZone: (id) => { zones.delete(id) } })
        refreshDecorations()
      },
      onDidChangeCursorSelection: (listener) => subscribe('selection', listener),
      onDidScrollChange: (listener) => subscribe('scroll', listener),
      onDidLayoutChange: (listener) => subscribe('layout', listener),
      addAction: (action) => { actions.set(action.id, action); return { dispose() { actions.delete(action.id) } } }
    }
    instance.current = { view, model, handle }
    const content = model.onDidChangeContent((event) => {
      if (disposed) return
      if (!applyingView) {
        applyingModel = true
        try {
          // Use line/column ranges, so CRLF documents retain their exact saved
          // newline convention while CodeMirror uses normalized line offsets.
          const changes = event.isFlush
            ? [{ from: 0, to: view.state.doc.length, insert: model.getValue() }]
            : event.changes.map((change) => ({
              from: offset({ lineNumber: change.range.startLineNumber, column: change.range.startColumn }),
              to: offset({ lineNumber: change.range.endLineNumber, column: change.range.endColumn }), insert: change.text
            })).sort((a, b) => a.from - b.from)
          view.dispatch({ changes })
        } finally { applyingModel = false }
      }
      live.current.onChange(model.getValue())
      refreshDecorations()
    })
    const marks = model.onDidChangeDecorations(refreshDecorations)
    const resize = new ResizeObserver(() => { if (!disposed) { view.requestMeasure(); emit('layout') } })
    resize.observe(container.current)
    live.current.onMount(handle)
    if (model.getValue() !== props.value) live.current.onChange(model.getValue())
    refreshDecorations()
    return () => {
      disposed = true
      if (undoBoundary) clearTimeout(undoBoundary)
      model.pushStackElement()
      content.dispose(); marks.dispose(); resize.disconnect()
      for (const collection of collections) model.deltaDecorations(collection.ids, [])
      collections.clear()
      releaseEditorModel(props.path, owner)
      instance.current = null
      view.destroy()
      for (const set of Object.values(listeners)) set.clear()
    }
  }, [props.path])

  useLayoutEffect(() => {
    const active = instance.current
    if (!active || active.model.isDisposed()) return
    const adoption = adoptedValue.current
    if (adoption && props.value === adoption.previous && props.value !== adoption.value) return
    adoptedValue.current = null
    if (active.model.getValue() !== props.value) {
      active.model.pushStackElement()
      active.model.pushEditOperations([], [{ range: active.model.getFullModelRange(), text: props.value }], () => null)
      active.model.pushStackElement()
    }
  }, [props.path, props.value])

  useLayoutEffect(() => {
    if (previousSaved.current !== props.savedValue) recordEditorSave(props.path, props.savedValue)
    previousSaved.current = props.savedValue
  }, [props.path, props.savedValue])
  useLayoutEffect(() => {
    instance.current?.view.dispatch({ effects: readonly.current.reconfigure(EditorState.readOnly.of(props.readOnly)) })
  }, [props.path, props.readOnly])

  useLayoutEffect(() => {
    if (!menu) return
    menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const close = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest('.latex-codemirror-menu')) setMenu(null)
    }
    document.addEventListener('pointerdown', close, true)
    window.addEventListener('blur', close)
    return () => { document.removeEventListener('pointerdown', close, true); window.removeEventListener('blur', close) }
  }, [menu])

  return <>
    <div ref={container} className="latex-codemirror-editor" />
    {menu && createPortal(<div ref={menuRef} className="context-menu latex-codemirror-menu" role="menu"
      onKeyDown={(event) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
        event.preventDefault(); event.stopPropagation()
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'))
        const current = items.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
        items[next]?.focus()
      }}
      style={{ left: menu.x, top: menu.y } as CSSProperties}>
      {menu.actions.map((action) => <button key={action.id} role="menuitem" onClick={() => {
        setMenu(null); void action.run()
      }}>{action.label}</button>)}
    </div>, document.body)}
  </>
}
