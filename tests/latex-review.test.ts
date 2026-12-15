import { describe, expect, it } from 'vitest'
import type { LatexComment, LatexInlineEditHistory, LatexSection } from '../src/shared/types'
import { appliedRange, numberedOutline, reviewItems } from '../src/renderer/src/lib/latexReview'

describe('Manuscript review', () => {
  const edit = {
    id: '1', path: 'results.tex', startLine: 6, prefixContext: 'one ', suffixContext: '.',
    status: 'applied', replacementText: 'term'
  } as LatexInlineEditHistory

  it('numbers comments and edits by manuscript file and line, not insertion order', () => {
    const comments = [
      { id: '1', path: 'results.tex', startLine: 8 },
      { id: '2', path: 'title.tex', startLine: 10 }
    ] as LatexComment[]
    const rows = reviewItems(comments, [edit], ['title.tex', 'results.tex', 'title.tex'])
    expect(rows.map(row => [row.number, row.key])).toEqual([[1, 'note:2'], [2, 'edit:1'], [3, 'note:1']])
  })

  it('anchors repeated text by unique context and skips ambiguous, missing or rolled-back edits', () => {
    expect(appliedRange('term one term.', edit)).toEqual({ from: 9, to: 13 })
    expect(appliedRange('new term.', edit)).toEqual({ from: 4, to: 8 })
    expect(appliedRange('one term. one term.', edit)).toBeNull()
    expect(appliedRange('missing', edit)).toBeNull()
    expect(appliedRange('one term.', { ...edit, status: 'rolled-back' })).toBeNull()
    expect(appliedRange('one .', { ...edit, replacementText: '' })).toEqual({ from: 4, to: 4 })
  })

  it('numbers nested sections even across skipped levels and resets at a new parent', () => {
    const sections = [2, 3, 3, 5, 2, 4].map(level => ({ level } as LatexSection))
    expect(numberedOutline(sections).map(row => row.number)).toEqual(['1', '1.1', '1.2', '1.2.1', '2', '2.1'])
  })
})
