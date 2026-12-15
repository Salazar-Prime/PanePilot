import type { editor, IPosition } from 'monaco-editor'

export interface ReviewMark {
  from: IPosition
  to: IPosition
  number: number
  selected: boolean
  before?: string
  reveal(): void
}

/** Bridge between CodeMirror's view and the shared document model. */
export interface LatexEditorHandle extends Pick<editor.IStandaloneCodeEditor,
  'getModel' | 'getSelection' | 'getScrollTop' | 'getScrollLeft' | 'setSelection' |
  'setPosition' | 'setScrollPosition' | 'revealLineInCenter' | 'revealRangeInCenterIfOutsideViewport' | 'focus'> {
  setReviewMarks(marks: ReviewMark[]): void
  layout(): void
  getLayoutInfo(): { width: number; height: number }
  getScrolledVisiblePosition(position: IPosition): { top: number; left: number; height: number } | null
  createDecorationsCollection(decorations: editor.IModelDeltaDecoration[]): { clear(): void }
  changeViewZones(callback: (accessor: Pick<editor.IViewZoneChangeAccessor, 'addZone' | 'removeZone'>) => void): void
  onDidChangeCursorSelection(listener: () => void): { dispose(): void }
  onDidScrollChange(listener: () => void): { dispose(): void }
  onDidLayoutChange(listener: () => void): { dispose(): void }
  addAction(action: Omit<editor.IActionDescriptor, 'run'> & { run(): void | Promise<void> }): { dispose(): void }
}

export type LatexEditorAction = Parameters<LatexEditorHandle['addAction']>[0]
