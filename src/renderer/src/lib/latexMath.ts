import { escapedAt, maskedLatex } from '../../../shared/latexIntelligence'

export interface LatexMathRange { from: number; to: number; source: string; display: boolean }
const environments = new Set(['equation', 'equation*', 'align', 'align*', 'alignat', 'alignat*',
  'gather', 'gather*', 'multline', 'multline*', 'displaymath', 'math', 'eqnarray', 'eqnarray*'])

/** Read-only preview extraction. No execution or mutation of the document. */
export function latexMathAt(source: string, position: number): LatexMathRange | null {
  if (source.length > 1024 * 1024 || position < 0 || position > source.length) return null
  const clean = maskedLatex(source)
  const tokens = /\\(?:\(|\)|\[|\]|begin\{[^}]+\}|end\{[^}]+\})|\$\$?/g
  let open: { token: string; at: number; content: number; display: boolean; environment?: string } | null = null
  let match: RegExpExecArray | null
  while ((match = tokens.exec(clean))) {
    if (escapedAt(clean, match.index)) continue
    const token = match[0]
    const environment = /^\\(begin|end)\{([^}]+)\}$/.exec(token)
    if (environment && !environments.has(environment[2])) continue
    if (!open) {
      if (token === '\\)' || token === '\\]' || environment?.[1] === 'end') continue
      open = { token, at: match.index, content: tokens.lastIndex,
        display: token === '$$' || token === '\\[' || !!environment && environment[2] !== 'math', environment: environment?.[2] }
      continue
    }
    const closes = open.environment ? environment?.[1] === 'end' && environment[2] === open.environment
      : token === (open.token === '\\(' ? '\\)' : open.token === '\\[' ? '\\]' : open.token)
    if (!closes) continue
    if (position >= open.at && position <= tokens.lastIndex) {
      const body = clean.slice(open.content, match.index).replace(/\\label\s*\{[^{}]*\}/g, '').trim()
      if (!body || body.length > 8000) return null
      const aligned = /^(align|alignat|eqnarray|multline)/.test(open.environment ?? '')
      return { from: open.at, to: tokens.lastIndex, display: open.display,
        source: aligned ? `\\begin{aligned}${body}\\end{aligned}` : body }
    }
    if (position < open.at) return null
    open = null
  }
  return null
}
