import { describe, expect, it } from 'vitest'
import { EditorState } from '@codemirror/state'
import { CompletionContext } from '@codemirror/autocomplete'
import { ensureSyntaxTree, foldable } from '@codemirror/language'
import { latexCodeMirrorCompletions, latexCodeMirrorLanguage, latexEnvironmentFolding } from '../src/renderer/src/lib/latexCodeMirrorLanguage'
import { loadLatexEditorEngine } from '../src/renderer/src/lib/latexEditorAdapter'

const state = (doc: string) => EditorState.create({ doc, extensions: [latexCodeMirrorLanguage, latexEnvironmentFolding] })

describe('LaTeX CodeMirror preview', () => {
  it('is opt-in per project and tolerates damaged preferences', () => {
    const storage = { getItem: () => '{"paper":"codemirror","other":"classic"}' }
    expect(loadLatexEditorEngine('paper', storage)).toBe('codemirror')
    expect(loadLatexEditorEngine('other', storage)).toBe('classic')
    expect(loadLatexEditorEngine('new', storage)).toBe('classic')
    expect(loadLatexEditorEngine('paper', { getItem: () => 'null' })).toBe('classic')
    expect(loadLatexEditorEngine('paper', { getItem: () => '{broken' })).toBe('classic')
  })

  it('keeps escaped percent literal while unescaped percent still starts a comment', () => {
    for (const doc of [String.raw`Text \% still text % actual comment`, String.raw`Text \\\% still text % actual comment`]) {
      const comments: Array<{ from: number; to: number }> = []
      ensureSyntaxTree(state(doc), doc.length, 100)!.iterate({ enter(node) {
        if (node.name.toLowerCase().includes('comment')) comments.push({ from: node.from, to: node.to })
      } })
      expect(comments).toEqual([{ from: doc.indexOf('% actual'), to: doc.length }])
    }
    const doc = String.raw`Text \\% actual comment`
    const comments: number[] = []
    ensureSyntaxTree(state(doc), doc.length, 100)!.iterate({ enter(node) {
      if (node.name.toLowerCase().includes('comment')) comments.push(node.from)
    } })
    expect(comments).toEqual([doc.indexOf('%')])
  })

  it('offers commands, linked environment snippets, and labels from the current source', () => {
    const complete = (doc: string) => latexCodeMirrorCompletions(new CompletionContext(state(doc), doc.length, true))
    expect(complete(String.raw`\sect`)?.options.map((item) => item.label)).toContain('section')
    expect(complete(String.raw`\beg`)?.options.find((item) => item.label === 'begin')?.type).toBe('snippet')
    expect(complete(String.raw`\begin{ali`)?.options.map((item) => item.label)).toContain('align')
    expect(complete(String.raw`\label{sec:method}` + '\n' + String.raw`See \ref{sec:`)?.options.map((item) => item.label)).toEqual(['sec:method'])
    expect(complete('Ordinary writing')).toBeNull()
  })

  it('folds nested environments and ignores commented closing commands', () => {
    const doc = String.raw`\begin{figure}
% \end{figure}
\begin{figure}
inner
\end{figure}
outer
\end{figure}`
    const source = state(doc)
    expect(foldable(source, 0, source.doc.line(1).to)).toEqual({ from: source.doc.line(1).to, to: source.doc.line(7).from })
    const unfinished = state(String.raw`\begin{figure}` + '\nNo end')
    expect(foldable(unfinished, 0, unfinished.doc.line(1).to)).toBeNull()
  })

  it('suggests project bibliography metadata after commas and optional citation arguments', () => {
    const index = { citations: [{key:'smith2026',title:'Research result',author:'A. Smith',year:'2026',path:'refs/all.bib'}],
      labels: [{key:'sec:remote',path:'parts/other.tex'}],files:2,truncated:false,warnings:[] }
    const doc = String.raw`See \parencite[chap. 2, p. 4]{oldkey, smi`
    const result = latexCodeMirrorCompletions(new CompletionContext(state(doc), doc.length, true), () => index)!
    expect(result.from).toBe(doc.indexOf('smi'))
    expect(result.options[0]).toMatchObject({label:'smith2026',detail:'2026 · A. Smith'})
    expect(result.options[0].info).toContain('Research result')
    const reference = String.raw`See \ref{sec:`
    expect(latexCodeMirrorCompletions(new CompletionContext(state(reference), reference.length, true), () => index)?.options[0].label).toBe('sec:remote')
  })
})
