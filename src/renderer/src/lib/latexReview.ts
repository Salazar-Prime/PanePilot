import type { LatexComment, LatexInlineEditHistory, LatexSection } from '@shared/types'

export type ReviewItem = {
  key: string
  path: string
  line: number
  number: number
} & ({ kind: 'comment'; note: LatexComment } | { kind: 'edit'; edit: LatexInlineEditHistory })

export function reviewItems(comments: LatexComment[], edits: LatexInlineEditHistory[], files: string[]): ReviewItem[] {
  const order = new Map([...new Set(files)].map((file, i) => [file, i]))
  const rows: ReviewItem[] = [
    ...comments.map(note => ({ key: 'note:' + note.id, path: note.path, line: note.startLine, number: 0, kind: 'comment' as const, note })),
    ...edits.map(edit => ({ key: 'edit:' + edit.id, path: edit.path, line: edit.startLine, number: 0, kind: 'edit' as const, edit }))
  ]
  rows.sort((a, b) => (order.get(a.path) ?? order.size) - (order.get(b.path) ?? order.size)
    || a.path.localeCompare(b.path) || a.line - b.line || a.key.localeCompare(b.key))
  rows.forEach((row, i) => { row.number = i + 1 })
  return rows
}

// Display-only anchors. Never guess where a short, repeated replacement belongs.
// Actual rollback always goes through the project's existing guarded operation.
export function appliedRange(source: string, edit: LatexInlineEditHistory) {
  if (edit.status !== 'applied' || edit.replacementText == null) return null
  const text = edit.replacementText
  const context = edit.prefixContext + text + edit.suffixContext
  const at = context ? source.indexOf(context) : -1
  const anchored = at >= 0 && source.indexOf(context, at + 1) === -1
  const from = anchored ? at + edit.prefixContext.length : text ? source.indexOf(text) : -1
  if (from < 0 || (!anchored && source.indexOf(text, from + 1) >= 0)) return null
  return { from, to: from + text.length }
}

// These are navigation ordinals, independent of any custom TeX counters.
export function numberedOutline(sections: LatexSection[]) {
  const stack: { level: number; index: number }[] = []
  return sections.map(section => {
    while (stack.length && stack[stack.length - 1].level > section.level) stack.pop()
    const parent = stack[stack.length - 1]
    if (parent?.level === section.level) parent.index++
    else stack.push({ level: section.level, index: 1 })
    return { ...section, number: stack.map(item => item.index).join('.'), depth: stack.length - 1 }
  })
}
