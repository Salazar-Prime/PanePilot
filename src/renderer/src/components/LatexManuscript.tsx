import { createPortal } from 'react-dom'
import { LatexModes, LatexTools, type LatexDesk } from './LatexDesk'
import { LatexReview } from './LatexReview'
import { appliedRange, numberedOutline, reviewItems, type ReviewItem } from '../lib/latexReview'
import type { ReviewMark } from '../lib/latexEditorAdapter'
import { monaco, recordEditorSave } from '../lib/monaco'
import { LatexSourceCache, type LatexSourceSnapshot } from '../lib/latexSourceCache'
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { LatexEditorHandle } from '../lib/latexEditorAdapter'
import { cachedUpdateRestartGuard, useUpdateRestartGuard } from '../lib/updateRestartGuards'
import {
  BookOpenText,
  Check,
  ChevronRight,
  CircleDotDashed,
  Crosshair,
  FileText,
  FolderSearch,
  MessageSquarePlus,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Save,
  Send,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'
import type {
  FilePreview,
  LatexChangeSet,
  LatexComment,
  LatexInlineEditHistory,
  LatexSection,
  LatexSourceSelection,
  LatexSourceFile,
  LatexWorkspace,
  Project
} from '@shared/types'
import {
  loadLatexManuscriptLayout,
  saveLatexManuscriptLayout
} from '../lib/latexManuscriptLayout'
import { latexGraphicAtColumn } from '../lib/latexGraphics'
import {
  loadLatexManuscriptView,
  saveLatexManuscriptView
} from '../lib/latexViewMemory'
import { addShowInFinderAction } from '../lib/monacoFinderAction'
import type { TerminalFileTarget } from '../lib/terminalFileLinks'
import { startSettledPolling } from '../lib/settledPolling'
import { useLatexReferenceIndex } from '../lib/useLatexReferenceIndex'
import type { LatexSourceLocation } from '@shared/latexIntelligence'

const CodeMirrorLatexEditor = lazy(() => import('./CodeMirrorLatexEditor').then((module) => ({ default: module.CodeMirrorLatexEditor })))

const latexSourceSnapshots = new LatexSourceCache((key) => cachedUpdateRestartGuard(`latex:${key}`, null))

function sourceSnapshotKey(projectId: string, path: string): string {
  return `${projectId}\u0000${path}`
}

function rememberSourceSnapshot(
  projectId: string,
  path: string,
  snapshot: LatexSourceSnapshot
): void {
  const key = sourceSnapshotKey(projectId, path)
  latexSourceSnapshots.delete(key)
  latexSourceSnapshots.set(key, snapshot)
  cachedUpdateRestartGuard(`latex:${key}`, snapshot.draft !== snapshot.savedContent ? 'Save your LaTeX source before updating PanePilot.' : null)
}

/** Finish a pending debounce when its project unmounts; never retry a failure. */
async function flushDetachedSource(projectId: string, path: string): Promise<void> {
  const key = sourceSnapshotKey(projectId, path)
  for (let turn = 0; turn < 2; turn++) {
    const snapshot = latexSourceSnapshots.get(key)
    if (!snapshot || snapshot.draft === snapshot.savedContent) return
    try {
      const result = await window.projectConsole.latex.saveSource(projectId, path, snapshot.draft, snapshot.savedContent)
      if (!result.saved) return
      const current = latexSourceSnapshots.get(key)
      if (!current || current.savedContent !== snapshot.savedContent) return
      rememberSourceSnapshot(projectId, path, { ...current, savedContent: snapshot.draft })
      recordEditorSave(`panepilot-latex/${projectId}/${path}`, snapshot.draft)
    } catch { return /* The cached draft and updater guard remain until revisited. */ }
  }
}

function mergeInlineEditIntoCachedDraft(
  snapshot: LatexSourceSnapshot,
  edit: LatexInlineEditHistory
): string | null {
  if (edit.replacementText == null) return null
  if (snapshot.draft === snapshot.savedContent) return null
  const anchored = `${edit.prefixContext}${edit.originalText}${edit.suffixContext}`
  const anchorIndex = snapshot.draft.indexOf(anchored)
  if (
    !anchored ||
    anchorIndex < 0 ||
    snapshot.draft.indexOf(anchored, anchorIndex + 1) >= 0
  ) {
    return null
  }
  const selectionStart = anchorIndex + edit.prefixContext.length
  return (
    snapshot.draft.slice(0, selectionStart) +
    edit.replacementText +
    snapshot.draft.slice(selectionStart + edit.originalText.length)
  )
}

interface Props {
  desk: LatexDesk
  visible?: boolean
  project: Project
  workspace: LatexWorkspace
  inlineEdits: LatexInlineEditHistory[]
  inlineHistoryRequest?: number | null
  comments: LatexComment[]
  inlineRunning: boolean
  selectedSectionId: string | null
  chatCounts: Map<string, number>
  changes: LatexChangeSet | null
  onSelectSection(id: string | null): void
  onOpenContext(): void
  onClearChanges(): Promise<void>
  onWorkspaceRefresh(): Promise<void>
  onInlineEdit(
    selection: LatexSourceSelection,
    instruction: string
  ): Promise<LatexInlineEditHistory>
  onRollbackInlineEdit(editId: string): Promise<LatexInlineEditHistory>
  onDeleteInlineEdit(editId: string): Promise<void>
  onCreateComment(
    selection: LatexSourceSelection,
    body: string
  ): Promise<LatexComment>
  onDeleteComment(commentId: string): Promise<void>
  onOpenFile(target: TerminalFileTarget): void
  onShowInPdf?(source: LatexSourceLocation): void
}

interface InlineEditState {
  selection: LatexSourceSelection
  top: number
  left: number
  above: boolean
  expanded: boolean
  instruction: string
  error: string
}

interface CommentComposerState {
  selection: LatexSourceSelection
  top: number
  left: number
  above: boolean
  body: string
  error: string
}

interface CommentAnchor {
  top: number | null
  range: monaco.Range | null
  stale: boolean
}

function locateCommentRange(
  model: monaco.editor.ITextModel,
  comment: LatexComment
): { range: monaco.Range; stale: boolean } {
  const fixed = model.validateRange(
    new monaco.Range(
      comment.startLine,
      comment.startColumn,
      comment.endLine,
      comment.endColumn
    )
  )
  if (model.getValueInRange(fixed) === comment.selectedText) {
    return { range: fixed, stale: false }
  }

  const source = model.getValue()
  const anchored = `${comment.prefixContext}${comment.selectedText}${comment.suffixContext}`
  const anchoredAt = anchored ? source.indexOf(anchored) : -1
  if (anchoredAt >= 0 && source.indexOf(anchored, anchoredAt + 1) < 0) {
    const start = anchoredAt + comment.prefixContext.length
    return {
      range: monaco.Range.fromPositions(
        model.getPositionAt(start),
        model.getPositionAt(start + comment.selectedText.length)
      ),
      stale: false
    }
  }

  const first = source.indexOf(comment.selectedText)
  if (first >= 0 && source.indexOf(comment.selectedText, first + 1) < 0) {
    return {
      range: monaco.Range.fromPositions(
        model.getPositionAt(first),
        model.getPositionAt(first + comment.selectedText.length)
      ),
      stale: false
    }
  }
  return { range: fixed, stale: true }
}

function latexOutlineSignature(source: string): string {
  return (
    source.match(
      /^\s*\\(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph|input|include)\b.*$/gm
    ) ?? []
  ).join('\n')
}

export function LatexManuscript({
  visible = true,
  desk,
  project,
  workspace,
  inlineEdits,
  inlineHistoryRequest,
  comments,
  inlineRunning,
  selectedSectionId,
  chatCounts,
  changes,
  onSelectSection,
  onOpenContext,
  onClearChanges,
  onWorkspaceRefresh,
  onInlineEdit,
  onRollbackInlineEdit,
  onDeleteInlineEdit,
  onCreateComment,
  onDeleteComment,
  onOpenFile,
  onShowInPdf
}: Props) {
  const rememberedViewRef = useRef(loadLatexManuscriptView(project.id))
  const pendingViewRestoreRef = useRef(rememberedViewRef.current)
  const pendingReloadViewRef =
    useRef<ReturnType<typeof loadLatexManuscriptView>>(null)
  const rememberedPath = rememberedViewRef.current?.path
  const initialPath = rememberedPath ?? workspace.details.mainFile
  const initialSourceRef = useRef(
    latexSourceSnapshots.get(sourceSnapshotKey(project.id, initialPath)) ?? null
  )
  const [reviewPath, setReviewPath] = useState<string | null>(
    rememberedPath && rememberedPath !== workspace.details.mainFile
      ? rememberedPath
      : null
  )
  const [path, setPath] = useState(initialPath)
  const [savedContent, setSavedContent] = useState(
    initialSourceRef.current?.savedContent ?? ''
  )
  const [draft, setDraft] = useState(initialSourceRef.current?.draft ?? '')
  const [loading, setLoading] = useState(initialSourceRef.current == null)
  const [saving, setSaving] = useState(false)
  const references = useLatexReferenceIndex(project.id, visible)
  const [editorReady, setEditorReady] = useState(0)
  const [sendingInlineEdit, setSendingInlineEdit] = useState(false)
  const [inlineEdit, setInlineEdit] = useState<InlineEditState | null>(null)
  const [commentComposer, setCommentComposer] =
    useState<CommentComposerState | null>(null)
  const [savingComment, setSavingComment] = useState(false)
  const [commentError, setCommentError] = useState('')
  const [commentAnchors, setCommentAnchors] = useState<Record<string, CommentAnchor>>({})
  const [manuscriptLayout, setManuscriptLayout] = useState(() =>
    loadLatexManuscriptLayout(project.id)
  )
  const [activeReview, setActiveReview] = useState<string | null>(null)
  const [pendingReview, setPendingReview] = useState<string | null>(null)
  const [reviewError, setReviewError] = useState('')
  const [floatingMap, setFloatingMap] = useState(false)
  const [cursor, setCursor] = useState({ lineNumber: 1, column: 1 })
  const [syncLine, setSyncLine] = useState<number | null>(null)
  const showEdits = () => desk.show('edits')
  useEffect(() => {
    if (inlineHistoryRequest != null) showEdits()
  }, [inlineHistoryRequest])
  const [busyInlineEditId, setBusyInlineEditId] = useState<string | null>(null)
  const [inlineHistoryError, setInlineHistoryError] = useState('')
  const [error, setError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [syncError, setSyncError] = useState('')
  const [diskConflict, setDiskConflict] = useState<LatexSourceFile | null>(null)
  const mountedRef = useRef(true)
  const loadRequestRef = useRef(0)
  const editVersionRef = useRef(0)
  const saveInFlightRef = useRef(false)
  const sourceReadInFlightRef = useRef(false)
  const sourceRevisionRef = useRef({ path: '', revision: '' })
  const editorRef = useRef<LatexEditorHandle | null>(null)
  const sourceNavigationRef = useRef<() => Promise<void>>(async () => {})
  const finderActionRef = useRef<{ dispose(): void } | null>(null)
  const graphicPreviewCacheRef = useRef(
    new Map<string, Promise<FilePreview | null>>()
  )
  const graphicResolutionCacheRef = useRef(
    new Map<string, Promise<{ path: string; preview: FilePreview } | null>>()
  )
  const activeFinderPathRef = useRef(path)
  const decorationsRef = useRef<{ clear(): void } | null>(null)
  const commentDecorationsRef = useRef<{ clear(): void } | null>(null)
  const viewZoneIdsRef = useRef<string[]>([])
  const inlineEditDisposablesRef = useRef<{ dispose(): void }[]>([])
  const inlinePromptRef = useRef<HTMLTextAreaElement | null>(null)
  const commentPromptRef = useRef<HTMLTextAreaElement | null>(null)
  const commentsRef = useRef<LatexComment[]>([])
  const commentsVisible = visible && desk.tool === 'comments'
  const commentsVisibleRef = useRef(commentsVisible)
  commentsVisibleRef.current = commentsVisible
  const commentFrameRef = useRef(0)
  const failedAutoSaveRef = useRef('')
  const inlineEditReloadGuardRef = useRef(false)
  const viewMemoryFrameRef = useRef(0)
  const dirty = draft !== savedContent
  const inlineBusy = sendingInlineEdit || inlineRunning
  const currentSourceRef = useRef({ path, draft, savedContent, loading, saving, inlineBusy, diskConflict })
  currentSourceRef.current = { path, draft, savedContent, loading, saving, inlineBusy, diskConflict }
  useUpdateRestartGuard(dirty || inlineBusy || saving || savingComment || !!commentComposer?.body.trim() ? 'Save LaTeX changes and wait for editor operations to finish before updating PanePilot.' : null)
  activeFinderPathRef.current = path
  const selectedSection =
    workspace.sections.find((section) => section.id === selectedSectionId) ?? null
  const desiredPath =
    reviewPath ?? selectedSection?.sourceFile ?? workspace.details.mainFile
  const fileChanges = changes?.files.find((file) => file.path === path) ?? null
  const totalChanges =
    changes?.files.reduce(
      (total, file) => total + file.additions + file.modifications + file.deletions,
      0
    ) ?? 0
  const commentsForPath = useMemo(
    () => comments.filter((comment) => comment.path === path),
    [comments, path]
  )
  commentsRef.current = commentsForPath

  function rememberCurrentView(): void {
    const editor = editorRef.current
    const selection = editor?.getSelection()
    if (!editor || !selection) return
    saveLatexManuscriptView(project.id, {
      path: activeFinderPathRef.current,
      selection: {
        startLineNumber: selection.startLineNumber,
        startColumn: selection.startColumn,
        endLineNumber: selection.endLineNumber,
        endColumn: selection.endColumn
      },
      scrollTop: editor.getScrollTop(),
      scrollLeft: editor.getScrollLeft()
    })
  }

  function scheduleViewMemory(): void {
    if (viewMemoryFrameRef.current) return
    viewMemoryFrameRef.current = window.requestAnimationFrame(() => {
      viewMemoryFrameRef.current = 0
      rememberCurrentView()
    })
  }

  function updateManuscriptLayout(
    update: Partial<typeof manuscriptLayout>
  ): void {
    setManuscriptLayout((current) => {
      const next = { ...current, ...update }
      saveLatexManuscriptLayout(project.id, next)
      return next
    })
    window.requestAnimationFrame(() => editorRef.current?.layout())
  }

  function updateCommentAnchors(): void {
    const editor = editorRef.current
    const model = editor?.getModel()
    if (!editor || !model) return
    const next: Record<string, CommentAnchor> = {}
    for (const comment of commentsRef.current) {
      const located = locateCommentRange(model, comment)
      const visible = editor.getScrolledVisiblePosition(
        located.range.getStartPosition()
      )
      next[comment.id] = {
        top: visible?.top ?? null,
        range: located.range,
        stale: located.stale
      }
    }
    // When several notes share one source line, stack their cards in the
    // margin rather than overlaying their text and delete controls.
    let bottom = -Infinity
    const positions = Object.values(next).filter(anchor => anchor.top != null && anchor.top > -70)
    for (const anchor of positions.sort((a, b) => a.top! - b.top!)) {
      anchor.top = Math.max(bottom, anchor.top!)
      bottom = anchor.top + 74
    }
    setCommentAnchors(next)
  }

  function scheduleCommentAnchors(): void {
    if (!commentsVisibleRef.current || !commentsRef.current.length || commentFrameRef.current) return
    commentFrameRef.current = window.requestAnimationFrame(() => {
      commentFrameRef.current = 0
      updateCommentAnchors()
    })
  }

  useEffect(() => {
    if (commentsVisible) scheduleCommentAnchors()
  }, [commentsVisible])

  function applyCommentDecorations(): void {
    const editor = editorRef.current
    const model = editor?.getModel()
    if (!editor || !model) return
    const decorations = commentsRef.current.flatMap(
      (comment): monaco.editor.IModelDeltaDecoration[] => {
        const located = locateCommentRange(model, comment)
        if (located.stale) return []
        return [{
          range: located.range,
          options: {
            className: 'latex-comment-selection',
            linesDecorationsClassName: 'latex-comment-gutter',
            hoverMessage: { value: `Comment: ${comment.body}` },
            stickiness:
              monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
          }
        }]
      }
    )
    commentDecorationsRef.current?.clear()
    commentDecorationsRef.current =
      editor.createDecorationsCollection(decorations)
    scheduleCommentAnchors()
  }

  async function load(nextPath: string, revealSection?: LatexSection | null) {
    const request = ++loadRequestRef.current
    if (nextPath === activeFinderPathRef.current && !revealSection) {
      const editor = editorRef.current
      const selection = editor?.getSelection()
      if (editor && selection) {
        pendingReloadViewRef.current = {
          path: nextPath,
          selection: {
            startLineNumber: selection.startLineNumber,
            startColumn: selection.startColumn,
            endLineNumber: selection.endLineNumber,
            endColumn: selection.endColumn
          },
          scrollTop: editor.getScrollTop(),
          scrollLeft: editor.getScrollLeft()
        }
      }
    } else {
      pendingReloadViewRef.current = null
    }
    setLoading(true)
    setError('')
    setSaveError('')
    try {
      const preview = await window.projectConsole.latex.readSource(project.id, nextPath)
      if (!mountedRef.current || request !== loadRequestRef.current) return
      if (preview.content == null) throw Error('The LaTeX source could not be read.')
      sourceRevisionRef.current = { path: nextPath, revision: preview.revision }
      setPath(nextPath)
      graphicPreviewCacheRef.current.clear()
      graphicResolutionCacheRef.current.clear()
      setSavedContent(preview.content)
      setDraft(preview.content)
      currentSourceRef.current = { ...currentSourceRef.current, path: nextPath, draft: preview.content, savedContent: preview.content }
      setDiskConflict(null)
      setSyncError('')
      failedAutoSaveRef.current = ''
      requestAnimationFrame(() => {
        if (revealSection && revealSection.sourceFile === nextPath) {
          editorRef.current?.revealLineInCenter(revealSection.startLine)
          editorRef.current?.setPosition({ lineNumber: revealSection.startLine, column: 1 })
        }
      })
    } catch (caught) {
      if (!mountedRef.current || request !== loadRequestRef.current) return
      if (
        pendingViewRestoreRef.current?.path === nextPath &&
        nextPath !== workspace.details.mainFile
      ) {
        pendingViewRestoreRef.current = null
        setReviewPath(null)
        return
      }
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      if (mountedRef.current && request === loadRequestRef.current) setLoading(false)
    }
  }

  useEffect(() => {
    if (desiredPath === path && !loading) {
      if (selectedSection) {
        editorRef.current?.revealLineInCenter(selectedSection.startLine)
      }
      return
    }
    void load(desiredPath, reviewPath ? null : selectedSection)
  }, [project.id, desiredPath])

  useLayoutEffect(() => {
    const remembered = pendingViewRestoreRef.current
    const editor = editorRef.current
    const model = editor?.getModel()
    if (
      loading ||
      !remembered ||
      remembered.path !== path ||
      !editor ||
      !model
    ) {
      return
    }
    // Request fresh layout before restoring the virtualized scroll position.
    editor.layout()
    const selection = model.validateRange(
      new monaco.Range(
        remembered.selection.startLineNumber,
        remembered.selection.startColumn,
        remembered.selection.endLineNumber,
        remembered.selection.endColumn
      )
    )
    editor.setSelection(selection)
    editor.setScrollPosition({
      scrollTop: remembered.scrollTop,
      scrollLeft: remembered.scrollLeft
    }, monaco.editor.ScrollType.Immediate)
    pendingViewRestoreRef.current = null
  }, [loading, path, savedContent, editorReady])

  // Restore after the editor has applied the refreshed document to its model.
  useEffect(() => {
    const remembered = pendingReloadViewRef.current
    const editor = editorRef.current
    const model = editor?.getModel()
    if (loading || !remembered || remembered.path !== path || !editor || !model) {
      return
    }
    editor.layout()
    editor.setSelection(
      model.validateRange(
        new monaco.Range(
          remembered.selection.startLineNumber,
          remembered.selection.startColumn,
          remembered.selection.endLineNumber,
          remembered.selection.endColumn
        )
      )
    )
    editor.setScrollPosition({
      scrollTop: remembered.scrollTop,
      scrollLeft: remembered.scrollLeft
    }, monaco.editor.ScrollType.Immediate)
    pendingReloadViewRef.current = null
  }, [loading, path, savedContent, editorReady])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      loadRequestRef.current++
      const current = currentSourceRef.current
      if (!current.loading) {
        rememberSourceSnapshot(project.id, current.path, { savedContent: current.savedContent, draft: current.draft })
        if (!current.inlineBusy && !current.diskConflict && !saveInFlightRef.current &&
          failedAutoSaveRef.current !== `${current.path}\u0000${current.draft}`) {
          void flushDetachedSource(project.id, current.path)
        }
      }
      if (viewMemoryFrameRef.current) {
        window.cancelAnimationFrame(viewMemoryFrameRef.current)
        viewMemoryFrameRef.current = 0
      }
      if (commentFrameRef.current) {
        window.cancelAnimationFrame(commentFrameRef.current)
        commentFrameRef.current = 0
      }
      rememberCurrentView()
      finderActionRef.current?.dispose()
      commentDecorationsRef.current?.clear()
      for (const disposable of inlineEditDisposablesRef.current) {
        disposable.dispose()
      }
      inlineEditDisposablesRef.current = []
    }
  }, [])

  useEffect(() => {
    setInlineEdit(null)
    setCommentComposer(null)
    setCommentError('')
    setManuscriptLayout(loadLatexManuscriptLayout(project.id))
    setInlineHistoryError('')
    setSaveError('')
    failedAutoSaveRef.current = ''
  }, [project.id])

  useEffect(() => {
    if (loading || error) return
    rememberSourceSnapshot(project.id, path, { savedContent, draft })
  }, [project.id, path, savedContent, draft, loading, error])

  useEffect(() => {
    if (!visible || loading) return
    let canceled = false
    const stop = startSettledPolling({
      intervalMs: 2000,
      visibility: document,
      focus: window,
      run: async () => {
        const before = currentSourceRef.current
        if (before.loading || before.saving || before.inlineBusy || saveInFlightRef.current ||
          inlineEditReloadGuardRef.current || sourceReadInFlightRef.current) return
        sourceReadInFlightRef.current = true
        const version = editVersionRef.current
        try {
          const known = sourceRevisionRef.current.path === path ? sourceRevisionRef.current.revision : ''
          const file = await window.projectConsole.latex.readSource(project.id, path, known || undefined)
          const current = currentSourceRef.current
          if (canceled || !mountedRef.current || current.path !== path || current.loading || current.saving ||
            current.inlineBusy || inlineEditReloadGuardRef.current || version !== editVersionRef.current ||
            current.savedContent !== before.savedContent) return
          sourceRevisionRef.current = { path, revision: file.revision }
          setSyncError('')
          if (file.content == null) return
          const live = editorRef.current?.getModel()?.getValue() ?? current.draft
          if (file.content === current.savedContent) {
            if (current.diskConflict) failedAutoSaveRef.current = ''
            setDiskConflict(null)
            return
          }
          if (live !== current.savedContent && live !== file.content) { setDiskConflict(file); return }
          rememberCurrentView()
          pendingReloadViewRef.current = loadLatexManuscriptView(project.id)
          currentSourceRef.current = { ...current, draft: file.content, savedContent: file.content, diskConflict: null }
          setSavedContent(file.content); setDraft(file.content); setDiskConflict(null)
          failedAutoSaveRef.current = ''
          rememberSourceSnapshot(project.id, path, { savedContent: file.content, draft: file.content })
          graphicPreviewCacheRef.current.clear(); graphicResolutionCacheRef.current.clear()
        } catch (caught) {
          if (!canceled && mountedRef.current) setSyncError(`Could not check source changes: ${caught instanceof Error ? caught.message : String(caught)}`)
        } finally { sourceReadInFlightRef.current = false }
      }
    })
    return () => { canceled = true; stop() }
  }, [project.id, path, visible, loading])

  useEffect(() => {
    if (
      !dirty ||
      diskConflict != null ||
      loading ||
      saving ||
      inlineBusy ||
      savingComment
    ) {
      return
    }
    const snapshot = draft
    const failureKey = `${path}\u0000${snapshot}`
    if (failedAutoSaveRef.current === failureKey) return
    const refreshOutline =
      latexOutlineSignature(snapshot) !== latexOutlineSignature(savedContent)
    const timer = window.setTimeout(() => {
      void save(snapshot, refreshOutline, true)
    }, 700)
    return () => window.clearTimeout(timer)
  }, [
    diskConflict,
    dirty,
    draft,
    savedContent,
    path,
    loading,
    saving,
    inlineBusy,
    savingComment
  ])

  useEffect(() => {
    applyDecorations()
  }, [fileChanges, draft])

  useEffect(() => {
    applyCommentDecorations()
  }, [commentsForPath, draft, path])

  async function save(
    content = draft,
    refreshWorkspace = true,
    automatic = false,
    expectedContent = savedContent
  ): Promise<boolean> {
    if (inlineBusy || saveInFlightRef.current) return false
    const targetPath = path
    saveInFlightRef.current = true
    setSaving(true)
    setSaveError('')
    try {
      const result = await window.projectConsole.latex.saveSource(project.id, targetPath, content, expectedContent)
      if (result.saved) {
        const cached = latexSourceSnapshots.get(sourceSnapshotKey(project.id, targetPath))
        if (cached && (cached.savedContent === expectedContent || cached.savedContent === content)) {
          rememberSourceSnapshot(project.id, targetPath, { ...cached, savedContent: content })
          recordEditorSave(`panepilot-latex/${project.id}/${targetPath}`, content)
        }
      }
      if (!mountedRef.current) {
        if (result.saved) await flushDetachedSource(project.id, targetPath)
        return result.saved
      }
      if (!result.saved) {
        if (activeFinderPathRef.current === targetPath) setDiskConflict(result.file)
        failedAutoSaveRef.current = `${targetPath}\u0000${content}`
        return false
      }
      if (activeFinderPathRef.current === targetPath) {
        currentSourceRef.current.savedContent = content
        sourceRevisionRef.current = { path: targetPath, revision: '' }
        setSavedContent(content); setDiskConflict(null)
      }
      failedAutoSaveRef.current = ''
      if (refreshWorkspace) {
        void onWorkspaceRefresh().catch((caught) => {
          if (mountedRef.current) setSaveError(
            `Saved, but the Document Map could not refresh: ${
              caught instanceof Error ? caught.message : String(caught)
            }`
          )
        })
      }
      return true
    } catch (caught) {
      if (automatic) failedAutoSaveRef.current = `${targetPath}\u0000${content}`
      if (mountedRef.current) setSaveError(caught instanceof Error ? caught.message : String(caught))
      return false
    } finally {
      saveInFlightRef.current = false
      if (mountedRef.current) setSaving(false)
    }
  }

  async function canNavigate(): Promise<boolean> {
    if (saveInFlightRef.current || loading) return false
    const current = currentSourceRef.current
    if (current.draft === current.savedContent) return true
    const snapshot = current.draft
    if (!(await save(snapshot, latexOutlineSignature(snapshot) !== latexOutlineSignature(current.savedContent)))) return false
    return currentSourceRef.current.draft === snapshot
  }

  async function showSourceInPdf() {
    if (!onShowInPdf || inlineBusy || busyInlineEditId != null || !(await canNavigate())) return
    const position = editorRef.current?.getSelection()?.getPosition()
    if (position && desk.mode === 'proof') setSyncLine(position.lineNumber)
    if (position) onShowInPdf({ path: activeFinderPathRef.current, line: position.lineNumber, column: position.column })
  }
  sourceNavigationRef.current = showSourceInPdf

  async function selectSection(section: LatexSection | null) {
    if (!(await canNavigate())) return
    setPendingReview(null)
    setFloatingMap(false)
    setReviewPath(null)
    onSelectSection(section?.id ?? null)
    const nextPath = section?.sourceFile ?? workspace.details.mainFile
    if (nextPath === path) {
      const line = section?.startLine ?? 1
      editorRef.current?.setPosition({ lineNumber: line, column: 1 })
      editorRef.current?.revealLineInCenter(line)
      editorRef.current?.focus()
    }
  }

  async function reviewFile(nextPath: string) {
    if (!(await canNavigate())) return
    setReviewPath(nextPath)
  }

  async function showActiveFileInFinder() {
    setError('')
    try {
      await window.projectConsole.files.showInFolder(
        project.id,
        activeFinderPathRef.current
      )
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  async function resolveGraphicPreview(
    candidates: string[],
    source: string
  ): Promise<{ path: string; preview: FilePreview } | null> {
    const resolutionKey = `${project.id}:${activeFinderPathRef.current}:${source}`
    let resolution = graphicResolutionCacheRef.current.get(resolutionKey)
    if (!resolution) {
      resolution = (async () => {
        let availableCandidates = candidates
        if (candidates.length > 2) {
          try {
            const candidateSet = new Set(candidates)
            const matches = await window.projectConsole.files.search(
              project.id,
              source.split('/').at(-1) ?? source
            )
            availableCandidates = matches
              .filter(
                (match) =>
                  match.kind === 'file' && candidateSet.has(match.path)
              )
              .map((match) => match.path)
          } catch {
            availableCandidates = []
          }
        }
        for (const candidate of availableCandidates) {
          const cacheKey = `${project.id}:${candidate}`
          let pending = graphicPreviewCacheRef.current.get(cacheKey)
          if (!pending) {
            while (graphicPreviewCacheRef.current.size >= 6) {
              const oldest = graphicPreviewCacheRef.current.keys().next().value
              if (typeof oldest !== 'string') break
              graphicPreviewCacheRef.current.delete(oldest)
            }
            pending = window.projectConsole.files
              .preview(project.id, candidate)
              .catch(() => null)
            graphicPreviewCacheRef.current.set(cacheKey, pending)
          }
          const preview = await pending
          if (preview) return { path: candidate, preview }
        }
        return null
      })()
      while (graphicResolutionCacheRef.current.size >= 12) {
        const oldest = graphicResolutionCacheRef.current.keys().next().value
        if (typeof oldest !== 'string') break
        graphicResolutionCacheRef.current.delete(oldest)
      }
      graphicResolutionCacheRef.current.set(resolutionKey, resolution)
    }
    return resolution
  }

  const handleMount = (editor: LatexEditorHandle) => {
    editorRef.current = editor
    setEditorReady((value) => value + 1)
    finderActionRef.current?.dispose()
    for (const disposable of inlineEditDisposablesRef.current) {
      disposable.dispose()
    }
    inlineEditDisposablesRef.current = []
    if (project.connectionId === 'local') {
      finderActionRef.current = addShowInFinderAction(
        editor,
        showActiveFileInFinder
      )
    }
    applyDecorations()
    applyCommentDecorations()
    if (selectedSection && selectedSection.sourceFile === path) {
      editor.revealLineInCenter(selectedSection.startLine)
    }

    function inlinePosition(
      selection: LatexSourceSelection,
      expanded: boolean
    ): Pick<InlineEditState, 'top' | 'left' | 'above'> | null {
      const visible = editor.getScrolledVisiblePosition({
        lineNumber: selection.endLine,
        column: selection.endColumn
      })
      if (!visible) return null
      const layout = editor.getLayoutInfo()
      const panelWidth = expanded ? 334 : 168
      const panelHeight = expanded ? 184 : 30
      const below = visible.top + visible.height + 7
      const above = below + panelHeight > layout.height - 8
      return {
        top: above ? Math.max(8, visible.top - panelHeight - 7) : below,
        left: Math.max(12, Math.min(visible.left, layout.width - panelWidth - 12)),
        above
      }
    }

    function captureSelection(expanded = false, forComment = false) {
      const model = editor.getModel()
      const range = editor.getSelection()
      if (!model || !range || range.isEmpty()) {
        setInlineEdit(null)
        if (!forComment) setCommentComposer(null)
        return
      }
      const selection: LatexSourceSelection = {
        path: activeFinderPathRef.current,
        startLine: range.startLineNumber,
        startColumn: range.startColumn,
        endLine: range.endLineNumber,
        endColumn: range.endColumn,
        text: model.getValueInRange(range)
      }
      const position = inlinePosition(selection, expanded)
      if (!position) return
      if (forComment) {
        setInlineEdit(null)
        setCommentComposer({
          selection,
          ...position,
          body: '',
          error:
            selection.text.length > 20_000
              ? 'Select no more than 20,000 characters.'
              : ''
        })
        window.requestAnimationFrame(() => commentPromptRef.current?.focus())
        return
      }
      setCommentComposer(null)
      setInlineEdit({
        selection,
        ...position,
        expanded,
        instruction: '',
        error:
          selection.text.length > 20_000
            ? 'Select no more than 20,000 characters.'
            : ''
      })
      if (expanded) {
        window.requestAnimationFrame(() => inlinePromptRef.current?.focus())
      }
    }

    function repositionInlineEdit() {
      setInlineEdit((current) => {
        if (!current) return null
        const position = inlinePosition(current.selection, current.expanded)
        return position ? { ...current, ...position } : current
      })
      setCommentComposer((current) => {
        if (!current) return null
        const position = inlinePosition(current.selection, true)
        return position ? { ...current, ...position } : current
      })
    }

    inlineEditDisposablesRef.current = [
      editor.addAction({ id: 'panepilot.latex.show-in-pdf', label: 'Show in PDF',
        run: () => sourceNavigationRef.current() }),
      editor.onDidChangeCursorSelection(() => {
        const position = editor.getSelection()?.getPosition()
        if (position) setCursor({ lineNumber: position.lineNumber, column: position.column })
        scheduleViewMemory()
        captureSelection()
      }),
      editor.onDidScrollChange(() => {
        scheduleViewMemory()
        repositionInlineEdit()
        scheduleCommentAnchors()
      }),
      editor.onDidLayoutChange(() => {
        repositionInlineEdit()
        scheduleCommentAnchors()
      }),
      editor.addAction({
        id: 'panepilot.latex.inline-edit',
        label: 'Edit Selection with AI',
        precondition: 'editorHasSelection',
        contextMenuGroupId: 'navigation',
        contextMenuOrder: 1.45,
        run: () => captureSelection(true)
      }),
      editor.addAction({
        id: 'panepilot.latex.add-comment',
        label: 'Add Comment to Selection',
        precondition: 'editorHasSelection',
        contextMenuGroupId: 'navigation',
        contextMenuOrder: 1.46,
        run: () => captureSelection(true, true)
      })
    ]
  }

  function expandInlineEdit() {
    const editor = editorRef.current
    if (!editor) return
    setInlineEdit((current) => {
      if (!current) return null
      const visible = editor.getScrolledVisiblePosition({
        lineNumber: current.selection.endLine,
        column: current.selection.endColumn
      })
      if (!visible) return current
      const layout = editor.getLayoutInfo()
      const panelHeight = 184
      const below = visible.top + visible.height + 7
      const above = below + panelHeight > layout.height - 8
      return {
        ...current,
        expanded: true,
        top: above ? Math.max(8, visible.top - panelHeight - 7) : below,
        left: Math.max(12, Math.min(visible.left, layout.width - 346)),
        above
      }
    })
    window.requestAnimationFrame(() => inlinePromptRef.current?.focus())
  }

  function closeInlineEdit() {
    setInlineEdit(null)
    editorRef.current?.focus()
  }

  function openCommentComposer() {
    const editor = editorRef.current
    if (!editor || !inlineEdit) return
    const visible = editor.getScrolledVisiblePosition({
      lineNumber: inlineEdit.selection.endLine,
      column: inlineEdit.selection.endColumn
    })
    if (!visible) return
    const layout = editor.getLayoutInfo()
    const panelHeight = 184
    const below = visible.top + visible.height + 7
    const above = below + panelHeight > layout.height - 8
    setCommentComposer({
      selection: inlineEdit.selection,
      top: above ? Math.max(8, visible.top - panelHeight - 7) : below,
      left: Math.max(12, Math.min(visible.left, layout.width - 346)),
      above,
      body: '',
      error: inlineEdit.error
    })
    setInlineEdit(null)
    window.requestAnimationFrame(() => commentPromptRef.current?.focus())
  }

  function closeCommentComposer() {
    setCommentComposer(null)
    editorRef.current?.focus()
  }

  async function submitComment() {
    if (
      !commentComposer ||
      !commentComposer.body.trim() ||
      savingComment ||
      saving
    ) return
    const request = commentComposer
    setCommentComposer((current) => current && { ...current, error: '' })
    try {
      const model = editorRef.current?.getModel()
      if (!model || activeFinderPathRef.current !== request.selection.path) {
        throw new Error('The selected source file is no longer open.')
      }
      const range = model.validateRange(
        new monaco.Range(
          request.selection.startLine,
          request.selection.startColumn,
          request.selection.endLine,
          request.selection.endColumn
        )
      )
      if (model.getValueInRange(range) !== request.selection.text) {
        throw new Error(
          'The selected text changed before the comment was added. Select it again and retry.'
        )
      }
      setSavingComment(true)
      if (dirty && !(await save())) return
      const created = await onCreateComment(request.selection, request.body)
      setCommentComposer(null)
      setCommentError('')
      if (desk.tool === 'review') setActiveReview('note:' + created.id)
      else desk.show('comments')
    } catch (caught) {
      setCommentComposer((current) =>
        current
          ? {
              ...current,
              error: caught instanceof Error ? caught.message : String(caught)
            }
          : current
      )
    } finally {
      setSavingComment(false)
    }
  }

  function revealComment(comment: LatexComment) {
    const editor = editorRef.current
    const model = editor?.getModel()
    if (!editor || !model) return
    const located = locateCommentRange(model, comment)
    if (located.stale) {
      setCommentError('Text moved. The original location could not be verified.')
      return
    }
    setCommentError('')
    editor.setSelection(located.range)
    editor.revealRangeInCenterIfOutsideViewport(located.range)
    editor.focus()
    scheduleCommentAnchors()
  }

  async function deleteComment(comment: LatexComment) {
    if (!window.confirm('Delete this comment? The manuscript will not change.')) return
    setCommentError('')
    try {
      await onDeleteComment(comment.id)
    } catch (caught) {
      setCommentError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  async function submitInlineEdit() {
    if (
      !inlineEdit ||
      !inlineEdit.instruction.trim() ||
      inlineBusy ||
      saving
    ) {
      return
    }
    const request = inlineEdit
    setInlineEdit((current) => current && { ...current, error: '' })
    let trackedModel: monaco.editor.ITextModel | null = null
    let trackedDecorationId: string | null = null
    let dispatched = false
    try {
      if (request.selection.text.length > 20_000) {
        throw new Error('Select no more than 20,000 characters.')
      }
      if (dirty && !(await save())) return

      const editor = editorRef.current
      const model = editor?.getModel() ?? null
      if (model && activeFinderPathRef.current === request.selection.path) {
        const range = model.validateRange(
          new monaco.Range(
            request.selection.startLine,
            request.selection.startColumn,
            request.selection.endLine,
            request.selection.endColumn
          )
        )
        if (model.getValueInRange(range) !== request.selection.text) {
          throw new Error(
            'The selected text changed before the inline edit started. Select it again and retry.'
          )
        }
        trackedModel = model
        const decorationIds = model.deltaDecorations([], [
          {
            range,
            options: {
              stickiness:
                monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
            }
          }
        ])
        trackedDecorationId = decorationIds[0] ?? null
      }

      dispatched = true
      inlineEditReloadGuardRef.current = true
      setSendingInlineEdit(true)
      setInlineEdit(null)
      const edit = await onInlineEdit(request.selection, request.instruction)
      const preview = await window.projectConsole.files.preview(
        project.id,
        edit.path
      )
      if (preview.binary || preview.truncated) {
        throw new Error(
          'The inline edit was applied, but PanePilot could not reload the LaTeX source.'
        )
      }
      const cached = latexSourceSnapshots.get(
        sourceSnapshotKey(project.id, edit.path)
      )
      const mergedCachedDraft = cached
        ? mergeInlineEditIntoCachedDraft(cached, edit)
        : null
      rememberSourceSnapshot(project.id, edit.path, {
        savedContent: preview.content,
        draft:
          mergedCachedDraft ??
          (cached && cached.draft !== cached.savedContent
            ? cached.draft
            : preview.content)
      })
      const activeModel = editorRef.current?.getModel()
      if (
        trackedModel &&
        !trackedModel.isDisposed() &&
        activeModel === trackedModel &&
        activeFinderPathRef.current === edit.path
      ) {
        const range = trackedDecorationId
          ? trackedModel.getDecorationRange(trackedDecorationId)
          : null
        if (
          range &&
          edit.replacementText != null &&
          trackedModel.getValueInRange(range) === edit.originalText
        ) {
          trackedModel.pushStackElement()
          trackedModel.pushEditOperations(
            [],
            [
              {
                range,
                text: edit.replacementText,
                forceMoveMarkers: true
              }
            ],
            () => null
          )
          trackedModel.pushStackElement()
        } else if (trackedModel.getValue() !== preview.content) {
          setInlineHistoryError(
            'The inline edit finished, but you changed its selected text while it was running. PanePilot kept your local draft; the applied revision remains in the editorial trail.'
          )
          showEdits()
        }
        setSavedContent(preview.content)
        setDraft(trackedModel.getValue())
        rememberSourceSnapshot(project.id, edit.path, {
          savedContent: preview.content,
          draft: trackedModel.getValue()
        })
      }
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught)
      if (dispatched) {
        setInlineHistoryError(message)
        showEdits()
      } else {
        setInlineEdit((current) =>
          current ? { ...current, error: message } : current
        )
      }
    } finally {
      if (
        trackedModel &&
        !trackedModel.isDisposed() &&
        trackedDecorationId
      ) {
        trackedModel.deltaDecorations([trackedDecorationId], [])
      }
      setSendingInlineEdit(false)
      window.setTimeout(() => {
        inlineEditReloadGuardRef.current = false
      }, 250)
    }
  }

  async function rollbackInlineEdit(edit: LatexInlineEditHistory) {
    // Flush unrelated typing before reading the rolled-back disk snapshot.
    // Otherwise a quick rollback could replace the still-unsaved local draft.
    if (!(await canNavigate())) return
    if (
      !window.confirm(
        'Restore the original selected text? The editorial-history entry will remain.'
      )
    ) {
      return
    }
    setBusyInlineEditId(edit.id)
    setInlineHistoryError('')
    try {
      const rolledBack = await onRollbackInlineEdit(edit.id)
      await load(rolledBack.path)
    } catch (caught) {
      setInlineHistoryError(
        caught instanceof Error ? caught.message : String(caught)
      )
    } finally {
      setBusyInlineEditId(null)
    }
  }

  async function deleteInlineEdit(edit: LatexInlineEditHistory) {
    if (!window.confirm('Delete this editorial-history entry? The document will not change.')) {
      return
    }
    setBusyInlineEditId(edit.id)
    setInlineHistoryError('')
    try {
      await onDeleteInlineEdit(edit.id)
    } catch (caught) {
      setInlineHistoryError(
        caught instanceof Error ? caught.message : String(caught)
      )
    } finally {
      setBusyInlineEditId(null)
    }
  }

  function clearViewZones(editor: LatexEditorHandle) {
    if (!viewZoneIdsRef.current.length) return
    editor.changeViewZones((accessor) => {
      for (const id of viewZoneIdsRef.current) accessor.removeZone(id)
    })
    viewZoneIdsRef.current = []
  }

  function applyDecorations() {
    const editor = editorRef.current
    const model = editor?.getModel()
    if (!editor || !model) return
    clearViewZones(editor)
    const maxLine = model.getLineCount()
    const decorations: monaco.editor.IModelDeltaDecoration[] = []
    for (const change of fileChanges?.highlights ?? []) {
      const line = Math.max(1, Math.min(maxLine, change.startLine))
      if (change.kind === 'deleted') continue
      const maxColumn = model.getLineMaxColumn(line)
      const startColumn = Math.max(1, Math.min(maxColumn, change.startColumn))
      const endColumn = Math.max(
        startColumn,
        Math.min(maxColumn, change.endColumn)
      )
      decorations.push({
        range: new monaco.Range(line, startColumn, line, endColumn),
        options: {
          isWholeLine: change.kind === 'added',
          className: `latex-change-${change.kind}`,
          linesDecorationsClassName: `latex-change-gutter-${change.kind}`,
          hoverMessage: {
            value:
              change.kind === 'modified'
                ? `Changed from: \`${change.originalText || 'empty line'}\``
                : 'Added by an Edit-mode chat'
          }
        }
      })
    }
    decorationsRef.current?.clear()
    decorationsRef.current = editor.createDecorationsCollection(decorations)

    editor.changeViewZones((accessor) => {
      for (const change of fileChanges?.highlights ?? []) {
        if (change.kind !== 'deleted') continue
        const node = document.createElement('div')
        node.className = 'latex-deleted-zone'
        node.textContent = change.originalText
        const id = accessor.addZone({
          afterLineNumber: Math.max(0, Math.min(maxLine, change.startLine - 1)),
          heightInLines: Math.max(1, change.originalText.split('\n').length),
          domNode: node
        })
        viewZoneIdsRef.current.push(id)
      }
    })
  }

  const sectionGroups = useMemo(() => numberedOutline(workspace.sections).map(section => ({
    ...section,
    chats: chatCounts.get(section.id) ?? 0
  })), [workspace.sections, chatCounts])
  const currentSection = useMemo(() => {
    for (let i = sectionGroups.length - 1; i >= 0; i--) {
      const section = sectionGroups[i]
      if (section.sourceFile === path && section.startLine <= cursor.lineNumber && section.endLine >= cursor.lineNumber) {
        return section
      }
    }
    return sectionGroups.find(section => section.sourceFile === path && section.id === selectedSectionId)
  }, [sectionGroups, path, cursor.lineNumber, selectedSectionId])
  const review = useMemo(() => reviewItems(comments, inlineEdits,
    [workspace.details.mainFile, ...workspace.sections.map(section => section.sourceFile)]),
    [comments, inlineEdits, workspace.sections, workspace.details.mainFile])
  const editRows = useMemo(() => review.filter(item => item.kind === 'edit')
    .sort((a, b) => b.edit.createdAt.localeCompare(a.edit.createdAt)), [review])

  const reviewOpen = desk.tool === 'review'
  const commentsOpen = desk.tool === 'comments'
  const historyOpen = desk.tool === 'edits'
  const dockedMap = desk.mode === 'desk' && !manuscriptLayout.mapHidden
  useEffect(() => { setFloatingMap(false) }, [desk.mode, visible])
  useEffect(() => {
    if (visible && desk.mode === 'desk' && manuscriptLayout.commentsHidden === commentsOpen) {
      updateManuscriptLayout({ commentsHidden: !commentsOpen })
    }
  }, [visible, desk.mode, commentsOpen, manuscriptLayout.commentsHidden])
  useEffect(() => {
    if (syncLine == null) return
    const timer = window.setTimeout(() => setSyncLine(null), 5000)
    return () => window.clearTimeout(timer)
  }, [syncLine])
  useEffect(() => {
    if (syncLine == null || !editorRef.current || desk.mode !== 'proof') return
    const mark = editorRef.current.createDecorationsCollection([{
      range: new monaco.Range(syncLine, 1, syncLine, 1),
      options: { isWholeLine: true, className: 'latex-proof-source' }
    }])
    return () => mark.clear()
  }, [syncLine, editorReady, desk.mode])

  async function selectReview(item: ReviewItem) {
    if (item.path !== path) {
      if (!(await canNavigate())) return
      setReviewPath(item.path)
    }
    setReviewError('')
    setActiveReview(item.key)
    setPendingReview(item.key)
  }

  useEffect(() => {
    const editor = editorRef.current
    const model = editor?.getModel()
    if (!editor || !model || loading || error) return
    if (!reviewOpen && !pendingReview) {
      editor.setReviewMarks([])
      return
    }
    const marks: ReviewMark[] = []
    const source = model.getValue()
    for (const item of review) {
      if (item.path !== path || (!reviewOpen && pendingReview !== item.key)) continue
      let range: monaco.Range | null = null
      if (item.kind === 'comment') {
        const located = locateCommentRange(model, item.note)
        if (!located.stale) range = located.range
      } else {
        const offsets = appliedRange(source, item.edit)
        if (offsets) range = monaco.Range.fromPositions(model.getPositionAt(offsets.from), model.getPositionAt(offsets.to))
      }
      if (range && reviewOpen) {
        marks.push({
          from: range.getStartPosition(), to: range.getEndPosition(),
          number: item.number, before: item.kind === 'edit' ? item.edit.originalText : undefined,
          selected: item.key === activeReview, reveal: () => {
            setActiveReview(item.key)
            setPendingReview(item.key)
          }
        })
      }
      if (item.key !== pendingReview) continue
      setPendingReview(null)
      if (range) {
        editor.setPosition(range.getStartPosition())
        editor.revealRangeInCenterIfOutsideViewport(range)
        setReviewError('')
      } else {
        setReviewError(item.kind === 'edit' && item.edit.status !== 'applied'
          ? 'This edit has no active replacement.' : 'Text moved. The original location could not be verified.')
      }
    }
    editor.setReviewMarks(marks)
  }, [reviewOpen, activeReview, pendingReview, path, review, loading, draft, error, editorReady])

  return (
    <div
      className={`latex-manuscript ${dockedMap ? '' : 'map-hidden'} ${floatingMap ? 'map-floating' : ''}`}
      data-layout={desk.mode}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        if (floatingMap) setFloatingMap(false)
        else if (historyOpen || reviewOpen) desk.hide()
      }}
    >
      <aside className="latex-outline">
        <header>
          <strong>Outline</strong>
          <button
            className="icon-button"
            onClick={() => void onWorkspaceRefresh()}
            title="Rescan sections"
          >
            <RefreshCw size={13} />
          </button>
          <button
            className="icon-button"
            onClick={() => floatingMap ? setFloatingMap(false) : updateManuscriptLayout({ mapHidden: true })}
            title="Hide document map"
            aria-label="Hide document map"
          >
            <PanelLeftClose size={13} />
          </button>
        </header>
        <button
          className={`latex-outline-main ${!currentSection && !reviewPath ? 'active' : ''}`}
          onClick={() => selectSection(null)}
        >
          <BookOpenText size={14} />
          <span title="Whole document"><strong>{workspace.details.mainFile}</strong></span>
          {(chatCounts.get('project') ?? 0) > 0 && (
            <em>{chatCounts.get('project')}</em>
          )}
        </button>
        <div className="latex-section-list">
          {sectionGroups.map((section) => (
            <button
              key={section.id}
              className={currentSection?.id === section.id ? 'active' : ''}
              title={`${section.title} · ${section.sourceFile}:${section.startLine}`}
              style={{ paddingLeft: `${5 + Math.min(4, section.depth) * 9}px` }}
              onClick={() => void selectSection(section)}
            >
              <small>{section.number}</small>
              <span><strong>{section.title}</strong></span>
              {section.chats > 0 && <em>{section.chats}</em>}
            </button>
          ))}
          {!sectionGroups.length && (
            <p>
              No section commands found. Add <code>\section{'{Title}'}</code> to the main file.
            </p>
          )}
        </div>
        <button
          className={`latex-context-link ${workspace.contextAvailable ? '' : 'missing'}`}
          onClick={onOpenContext}
          disabled={!workspace.contextAvailable}
        >
          <FolderSearch size={14} />
          <span>
            <strong>{workspace.details.contextFolder}/</strong>
            <small>
              {workspace.contextAvailable ? 'Agent research context' : 'Folder not found'}
            </small>
          </span>
        </button>
      </aside>

      <section className="latex-source-pane">
        <header className="latex-source-toolbar">
          <button className="latex-map-open" title="Show document map" aria-label="Show document map"
            onClick={() => {
              if (desk.mode === 'desk' && !dockedMap && (editorRef.current?.getLayoutInfo().width ?? 0) > 655)
                updateManuscriptLayout({ mapHidden: false })
              else setFloatingMap(!floatingMap)
            }}><PanelLeftOpen size={15} /></button>
          <div className="latex-source-identity" title={path}>
            <FileText size={14} /><strong>{path}</strong>
            {currentSection && <><ChevronRight size={12} /><span>{currentSection.number} &nbsp;{currentSection.title}</span></>}
          </div>
          <button className="latex-save-chip" onClick={() => void save()} disabled={!dirty || saving || inlineBusy || !!diskConflict}
            title={inlineBusy ? 'Applying inline revision' : 'Save source (⌘S)'}>
            {saving || inlineBusy ? <CircleDotDashed className="spin" size={13} /> : dirty ? <Save size={13} /> : <Check size={13} />}
            <span className={dirty ? 'latex-unsaved' : ''}>
              {inlineBusy ? 'Editing…' : saving ? 'Saving…' : dirty ? 'Save' : 'Saved'}
            </span>
          </button>
          {onShowInPdf && <button className="latex-show-in-pdf" aria-label="Show source position in PDF"
            title="Show the current cursor position in the compiled PDF" disabled={loading || saving || inlineBusy || busyInlineEditId != null}
            onClick={() => void showSourceInPdf()}><Crosshair size={14} /><span>Show in PDF</span></button>}
          {!desk.tool && <LatexTools tool={null} onShow={desk.show} edits={inlineEdits.length} comments={comments.length} />}
          <LatexModes desk={desk} />
        </header>

        {diskConflict && <div className="latex-save-error latex-source-conflict" role="alert">
          <span>This file changed outside PanePilot. Your unsaved edits are safe; autosave is waiting for your choice.</span>
          <button disabled={saving || inlineBusy || loading} onClick={() => {
            if (window.confirm('Replace your unsaved changes with the latest file from disk?')) void load(path)
          }}>Load disk version</button>
          <button disabled={saving || inlineBusy} onClick={() => {
            if (diskConflict.content != null && window.confirm('Replace the changed disk file with your current editor text?'))
              void save(draft, true, false, diskConflict.content)
          }}>Keep my version</button>
        </div>}
        {syncError && <div className="latex-save-error" role="status"><span>{syncError}</span></div>}
        {references.error || references.index?.warnings.length ?
          <div className="latex-reference-warning" role="status">References: {references.error || references.index?.warnings.join(' ')}</div> : null}

        {saveError && (
          <div className="latex-save-error" role="alert">
            <span>{saveError}</span>
            <button
              type="button"
              onClick={() => setSaveError('')}
              aria-label="Dismiss save error"
            >
              <X size={12} />
            </button>
          </div>
        )}

        {totalChanges > 0 && (
          <div className="latex-change-ribbon">
            <Sparkles size={13} />
            <span>{totalChanges} agent changes</span>
            <div>
              {changes?.files.map((file) => (
                <button
                  key={file.path}
                  className={file.path === path ? 'active' : ''}
                  onClick={() => reviewFile(file.path)}
                >
                  {file.path}
                </button>
              ))}
            </div>
            <button
              className="latex-clear-changes"
              onClick={() => void onClearChanges()}
            >
              <Check size={12} /> Clear highlights
            </button>
          </div>
        )}

        {error ? (
          <div className="latex-editor-error">
            <FileText size={26} />
            <strong>Source file unavailable</strong>
            <p>{error}</p>
          </div>
        ) : (
          <div className="latex-editor-stage">
            <div className={`latex-editor-shell ${loading ? 'loading' : ''}`}>
            <Suspense fallback={<div className="latex-editor-loading">Loading LaTeX editor…</div>}>
              <CodeMirrorLatexEditor
                path={`panepilot-latex/${project.id}/${path}`}
                value={draft} savedValue={savedContent} readOnly={loading || busyInlineEditId != null} references={references.index}
                onSave={() => {
                  if (visible && dirty && !saving && !inlineBusy) void save()
                }}
                onChange={(value) => {
                  editVersionRef.current++
                  currentSourceRef.current.draft = value
                  setDraft(value)
                }}
                onMount={handleMount}
                graphicPreview={async (line, column) => {
                  const reference = latexGraphicAtColumn(line, activeFinderPathRef.current, column)
                  return reference ? resolveGraphicPreview(reference.candidates, reference.source) : null
                }}
                openGraphic={(target) => onOpenFile({ path: target, line: null, column: null })}
              />
            </Suspense>
            {inlineEdit && (
              <div
                className={`latex-inline-edit ${
                  inlineEdit.expanded ? 'expanded' : 'collapsed'
                } ${inlineEdit.above ? 'above' : 'below'}`}
                style={{ top: inlineEdit.top, left: inlineEdit.left }}
                onPointerDown={(event) => event.stopPropagation()}
              >
                {inlineEdit.expanded ? (
                  <div className="latex-inline-card">
                    <header>
                      <span>
                        <Sparkles size={12} /> Inline edit
                      </span>
                      <small>
                        {inlineEdit.selection.path} · L{inlineEdit.selection.startLine}
                        {inlineEdit.selection.endLine !==
                          inlineEdit.selection.startLine &&
                          `–${inlineEdit.selection.endLine}`}
                      </small>
                      <button
                        type="button"
                        onClick={closeInlineEdit}
                        aria-label="Close inline edit"
                      >
                        ×
                      </button>
                    </header>
                    <textarea
                      ref={inlinePromptRef}
                      aria-label="Inline edit instruction"
                      value={inlineEdit.instruction}
                      onChange={(event) =>
                        setInlineEdit((current) =>
                          current
                            ? { ...current, instruction: event.target.value }
                            : current
                        )
                      }
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.preventDefault()
                          event.stopPropagation()
                          closeInlineEdit()
                        } else if (
                          event.key === 'Enter' &&
                          (event.metaKey || event.ctrlKey)
                        ) {
                          event.preventDefault()
                          void submitInlineEdit()
                        }
                      }}
                      placeholder="Describe the change to this selection…"
                      rows={3}
                    />
                    <footer>
                      <span>
                        {inlineBusy
                          ? 'Another editorial change is still running'
                          : 'Codex applies the change directly to this selection'}
                      </span>
                      <button
                        type="button"
                        className="latex-inline-submit"
                        onClick={() => void submitInlineEdit()}
                        disabled={
                          inlineBusy ||
                          !inlineEdit.instruction.trim() ||
                          inlineEdit.selection.text.length > 20_000
                        }
                      >
                        <Send size={11} />
                        {inlineBusy
                          ? 'Applying…'
                          : 'Apply edit'}
                      </button>
                    </footer>
                    {inlineEdit.error && (
                      <p role="alert">{inlineEdit.error}</p>
                    )}
                  </div>
                ) : (
                  <div className="latex-selection-actions">
                    <button
                      type="button"
                      className="latex-inline-chip"
                      onClick={expandInlineEdit}
                      title="Ask a writing agent to edit this selection"
                    >
                      <Sparkles size={11} /> Edit
                    </button>
                    <button
                      type="button"
                      className="latex-comment-chip"
                      onClick={openCommentComposer}
                      title="Add a margin comment to this selection"
                    >
                      <MessageSquarePlus size={11} /> Comment
                    </button>
                  </div>
                )}
              </div>
            )}
            {commentComposer && (
              <div
                className={`latex-inline-edit latex-comment-composer ${
                  commentComposer.above ? 'above' : 'below'
                }`}
                style={{ top: commentComposer.top, left: commentComposer.left }}
                onPointerDown={(event) => event.stopPropagation()}
              >
                <div className="latex-inline-card">
                  <header>
                    <span>
                      <MessageSquarePlus size={12} /> Margin comment
                    </span>
                    <small>
                      {commentComposer.selection.path} · L
                      {commentComposer.selection.startLine}
                    </small>
                    <button
                      type="button"
                      onClick={closeCommentComposer}
                      aria-label="Close comment composer"
                    >
                      ×
                    </button>
                  </header>
                  <textarea
                    ref={commentPromptRef}
                    aria-label="Comment"
                    value={commentComposer.body}
                    onChange={(event) =>
                      setCommentComposer((current) =>
                        current ? { ...current, body: event.target.value } : current
                      )
                    }
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.preventDefault()
                        event.stopPropagation()
                        closeCommentComposer()
                      } else if (
                        event.key === 'Enter' &&
                        (event.metaKey || event.ctrlKey)
                      ) {
                        event.preventDefault()
                        void submitComment()
                      }
                    }}
                    placeholder="Leave an editorial note on this selection…"
                    rows={3}
                  />
                  <footer>
                    <span>The note stays attached to the selected source</span>
                    <button
                      type="button"
                      className="latex-comment-submit"
                      onClick={() => void submitComment()}
                      disabled={saving || savingComment || !commentComposer.body.trim()}
                    >
                      <MessageSquarePlus size={11} />
                      {savingComment ? 'Adding…' : 'Add comment'}
                    </button>
                  </footer>
                  {commentComposer.error && (
                    <p role="alert">{commentComposer.error}</p>
                  )}
                </div>
              </div>
            )}
            </div>
          </div>
        )}
        <footer className="latex-source-meta">
          <span>Ln {cursor.lineNumber}, Col {cursor.column}</span>
          <span>UTF-8</span>
          <span>{workspace.details.compiler === 'lualatex' ? 'LuaLaTeX' : workspace.details.compiler === 'xelatex' ? 'XeLaTeX'
            : workspace.details.compiler === 'pdflatex' ? 'pdfLaTeX' : 'Auto compiler'}</span>
        </footer>
      </section>
      {desk.mode === 'focus' && !floatingMap && !!sectionGroups.length && (
        <nav aria-label="Jump to section" className="latex-focus-rail">
          {sectionGroups.map(section => <button key={section.id} title={section.title} aria-label={section.title}
            aria-current={currentSection?.id === section.id} onClick={() => void selectSection(section)}>
            <span>{section.number} &nbsp; {section.title}</span>
          </button>)}
        </nav>
      )}
      {desk.target && (reviewOpen || historyOpen) && createPortal(
        <LatexReview key={desk.tool} items={historyOpen ? editRows : review} editsOnly={historyOpen}
          selected={activeReview} onSelect={item => void selectReview(item)} onClose={desk.hide}
          busyId={busyInlineEditId} error={inlineHistoryError || commentError || reviewError}
          onRollback={rollbackInlineEdit} onDeleteEdit={deleteInlineEdit} onDeleteComment={deleteComment} />,
        desk.target
      )}
      {desk.target && commentsOpen && createPortal(
        <aside className="latex-comment-margin" aria-label="Manuscript comments">
          <div className="latex-comment-margin-label">
            <span>In this file · {commentsForPath.length}</span>
            <button onClick={() => desk.choose('review')}>Review all {comments.length}</button>
          </div>
          {commentError && (
            <p className="latex-comment-error" role="alert">{commentError}</p>
          )}
          {!commentsForPath.length && (
            <div className="latex-comment-empty">
              <MessageSquareText size={17} />
              <span>Select text, then choose Comment.</span>
            </div>
          )}
          {commentsForPath.map((comment, index) => {
            const anchor = commentAnchors[comment.id]
            if (!anchor || anchor.top == null) return null
            return (
              <article
                key={comment.id}
                className={`latex-comment-card ${anchor.stale ? 'stale' : ''}`}
                style={{ top: anchor.top }}
              >
                <button
                  type="button"
                  className="latex-comment-card-main"
                  onClick={() => revealComment(comment)}
                  title="Reveal commented text"
                >
                  <span className="latex-comment-number">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span>
                    <strong>{comment.body}</strong>
                    <small>
                      L{comment.startLine} · “{comment.selectedText.replace(/\s+/g, ' ').trim()}”
                    </small>
                  </span>
                </button>
                <button
                  type="button"
                  className="latex-comment-delete"
                  onClick={() => void deleteComment(comment)}
                  aria-label={`Delete comment ${index + 1}`}
                  title="Delete comment"
                >
                  <Trash2 size={11} />
                </button>
                {anchor.stale && <em>Text moved</em>}
              </article>
            )
          })}
        </aside>, desk.target
      )}
    </div>
  )
}
