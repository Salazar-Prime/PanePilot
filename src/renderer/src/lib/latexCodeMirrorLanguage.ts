import { StreamLanguage, HighlightStyle, syntaxHighlighting, foldService } from '@codemirror/language'
import { stex } from '@codemirror/legacy-modes/mode/stex'
import { tags } from '@lezer/highlight'
import { snippetCompletion, type CompletionContext, type Completion } from '@codemirror/autocomplete'
import { sourceReferences, type LatexCompletionIndex } from '../../../shared/latexIntelligence'

// MIT CodeMirror TeX mode, with PanePilot-authored completion/folding. No
// Overleaf parser, grammar, app code, cloud APIs, or paid features are bundled.
export const latexCodeMirrorLanguage = StreamLanguage.define({
  ...stex,
  token(stream, state) {
    if (stream.match(/^\\%/)) return null
    return stex.token(stream, state)
  }
})
export const latexCodeMirrorHighlighting = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.comment, color: '#68717e', fontStyle: 'italic' },
  { tag: tags.tagName, color: '#7ccbb2' },
  { tag: tags.keyword, color: '#9aa9ff' },
  { tag: tags.atom, color: '#c6a96a' },
  { tag: tags.bracket, color: '#c6a96a' },
  { tag: tags.special(tags.variableName), color: '#d7b6df' },
  { tag: tags.number, color: '#d48e9b' }
]))

const commands = ['section', 'subsection', 'subsubsection', 'chapter', 'part', 'paragraph',
  'textbf', 'textit', 'emph', 'label', 'ref', 'eqref', 'autoref', 'cite', 'citep', 'citet',
  'usepackage', 'documentclass', 'includegraphics', 'input', 'include', 'footnote',
  'caption', 'item', 'frac', 'sqrt', 'sum', 'int', 'alpha', 'beta', 'gamma', 'delta',
  'theta', 'lambda', 'mu', 'sigma', 'phi', 'omega', 'times', 'cdot', 'left', 'right',
  'mathrm', 'mathbf', 'mathbb', 'mathcal', 'operatorname', 'newcommand']
const environments = ['equation', 'equation*', 'align', 'align*', 'gather', 'figure',
  'table', 'tabular', 'itemize', 'enumerate', 'description', 'abstract', 'proof',
  'theorem', 'lemma', 'verbatim', 'center', 'minipage']

export function latexCodeMirrorCompletions(context: CompletionContext, getIndex: () => LatexCompletionIndex | undefined = () => undefined) {
  const index = getIndex()
  const argument = context.matchBefore(/\\(?:begin|end|ref|eqref|autoref|pageref|cref|Cref|[a-zA-Z]*cite[a-zA-Z]*)\*?(?:\[[^\]\n]*\]){0,2}\{[^{}\n]*$/)
  if (argument) {
    const command = /^\\([a-zA-Z]+)/.exec(argument.text)![1]
    const lastComma = argument.text.lastIndexOf(',')
    const start = Math.max(argument.text.indexOf('{'), lastComma) + 1
    const from = argument.from + start + (/^\s*/.exec(argument.text.slice(start))?.[0].length ?? 0)
    let options: Completion[] = []
    if (command === 'begin' || command === 'end') options = environments.map((label) => ({ label, type: 'type' }))
    else {
      const source = sourceReferences(context.state.doc.toString(), 'Current file')
      const items: Array<{ key: string; path: string; title?: string; author?: string; year?: string }> = command.toLowerCase().includes('cite')
        ? [...(index?.citations ?? []), ...source.citations]
        : [...source.labels, ...(index?.labels ?? [])]
      const unique = new Map(items.map((item) => [item.key, item]))
      options = [...unique.values()].slice(0, 5000).map((item) => ({ label: item.key, type: 'constant',
        detail: 'year' in item ? [item.year, item.author].filter(Boolean).join(' · ').slice(0, 90) : item.path,
        info: 'title' in item ? [item.title, item.author, item.year, item.path].filter(Boolean).join('\n') : item.path }))
    }
    return { from, options, validFor: (text: string) => index === getIndex() && /^[\w:*.\/-]*$/.test(text) }
  }
  const command = context.matchBefore(/\\[a-zA-Z]*$/)
  if (!command) return null
  const options: Completion[] = commands.map((label) => ({ label, type: 'function' }))
  options.unshift(snippetCompletion('begin{${environment}}\n\t${}\n\\end{${environment}}', {
    label: 'begin', detail: 'environment', type: 'snippet'
  }))
  return { from: command.from + 1, options, validFor: /^[a-zA-Z]*$/ }
}

function uncommented(line: string): string {
  // Ignore only unescaped percent; an even run of backslashes starts a comment.
  for (let index = 0; index < line.length; index++) {
    if (line[index] !== '%') continue
    let slashes = 0
    for (let before = index - 1; before >= 0 && line[before] === '\\'; before--) slashes++
    if (slashes % 2 === 0) return line.slice(0, index)
  }
  return line
}

export const latexEnvironmentFolding = foldService.of((state, from) => {
  const line = state.doc.lineAt(from)
  const opening = /\\begin\{([^}]+)\}/.exec(uncommented(line.text))
  if (!opening) return null
  let depth = 1
  // Fold on demand, bounded even for a very large or unfinished manuscript.
  for (let number = line.number + 1; number <= Math.min(state.doc.lines, line.number + 10_000); number++) {
    const next = state.doc.line(number)
    for (const match of uncommented(next.text).matchAll(/\\(begin|end)\{([^}]+)\}/g)) {
      if (match[2] !== opening[1]) continue
      depth += match[1] === 'begin' ? 1 : -1
      if (!depth) return { from: line.to, to: next.from }
    }
  }
  return null
})
