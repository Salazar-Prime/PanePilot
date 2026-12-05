import type { editor, IPosition } from 'monaco-editor'

/** Manuscript features use this small surface; only the classic view needs Monaco's DOM editor. */
export interface LatexEditorHandle extends Pick<editor.IStandaloneCodeEditor,
  'getModel' | 'getSelection' | 'getScrollTop' | 'getScrollLeft' | 'setSelection' |
  'setPosition' | 'setScrollPosition' | 'revealLineInCenter' | 'revealRangeInCenterIfOutsideViewport' | 'focus'> {
  readonly kind?: 'codemirror'
  layout(): void
  getLayoutInfo(): { width: number; height: number }
  getScrolledVisiblePosition(position: IPosition): { top: number; left: number; height: number } | null
  createDecorationsCollection(decorations: editor.IModelDeltaDecoration[]): { clear(): void }
  changeViewZones(callback: (accessor: Pick<editor.IViewZoneChangeAccessor, 'addZone' | 'removeZone'>) => void): void
  onDidChangeCursorSelection(listener: () => void): { dispose(): void }
  onDidChangeModel(listener: () => void): { dispose(): void }
  onDidScrollChange(listener: () => void): { dispose(): void }
  onDidLayoutChange(listener: () => void): { dispose(): void }
  addAction(action: Omit<editor.IActionDescriptor, 'run'> & { run(): void | Promise<void> }): { dispose(): void }
}

export type LatexEditorEngine = 'classic' | 'codemirror'
const STORAGE_KEY = 'panepilot.latex-editor-by-project'

export function loadLatexEditorEngine(projectId: string, storage: Pick<Storage, 'getItem'> = localStorage): LatexEditorEngine {
  try { return JSON.parse(storage.getItem(STORAGE_KEY) ?? '{}')[projectId] === 'codemirror' ? 'codemirror' : 'classic' }
  catch { return 'classic' }
}

export function saveLatexEditorEngine(projectId: string, engine: LatexEditorEngine): void {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    const values = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...values, [projectId]: engine }))
  } catch { /* A storage error must not block trying the editor. */ }
}

export type LatexEditorAction = Parameters<LatexEditorHandle['addAction']>[0]
