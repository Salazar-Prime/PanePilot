import katex from 'katex'
import DOMPurify from 'dompurify'
import 'katex/dist/katex.min.css'
import type { LatexMathRange } from './latexMath'

export function renderLatexMathPreview(range: LatexMathRange): HTMLElement {
  const dom = document.createElement('div')
  dom.className = 'latex-math-preview'
  const label = document.createElement('small')
  label.textContent = 'Math preview'
  dom.append(label)
  const formula = document.createElement('div')
  formula.className = 'latex-math-formula'
  try {
    const markup = katex.renderToString(range.source, { displayMode: range.display, throwOnError: true,
      trust: false, strict: 'ignore', maxSize: 12, maxExpand: 300, output: 'htmlAndMathml', macros: Object.create(null) })
    formula.innerHTML = DOMPurify.sanitize(markup, { USE_PROFILES: { html: true, svg: true, mathMl: true } })
  } catch {
    formula.className += ' unavailable'
    formula.textContent = 'This formula uses syntax or macros not supported by the quick preview. Compile the PDF to see its full rendering.'
    const code = document.createElement('code')
    code.textContent = range.source.slice(0, 1000)
    formula.append(code)
  }
  dom.append(formula)
  return dom
}
