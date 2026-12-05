export interface LatexCitation {
  key: string
  title: string
  author: string
  year: string
  path: string
}
export interface LatexCompletionIndex {
  citations: LatexCitation[]
  labels: Array<{ key: string; path: string }>
  files: number
  truncated: boolean
  warnings: string[]
}
export interface LatexSourceLocation { path: string; line: number; column: number }
export interface LatexSourceRequest extends LatexSourceLocation { id: number }
export interface LatexPdfLocation { page: number; x: number; y: number; width: number; height: number }
export interface LatexSyncIdentity { projectId: string; pdfHash: string; sidecarHash: string }

export function escapedAt(source: string, at: number): boolean {
  let count = 0
  for (let i = at - 1; i >= 0 && source[i] === '\\'; i--) count++
  return count % 2 === 1
}

/** Keep offsets stable while excluding comments and verbatim material. */
export function maskedLatex(source: string): string {
  const tokens = /\\begin\{(verbatim\*?|lstlisting|minted)\}|\\verb\*?([^\w\s])|%[^\r\n]*/g
  const parts: string[] = []
  let match: RegExpExecArray | null, previous = 0
  while ((match = tokens.exec(source))) {
    if (escapedAt(source, match.index)) continue
    let end = tokens.lastIndex
    if (match[1]) {
      const close = `\\end{${match[1]}}`
      const found = source.indexOf(close, end)
      end = found < 0 ? source.length : found + close.length
    } else if (match[2]) {
      const newline = source.indexOf('\n', end)
      const found = source.indexOf(match[2], end)
      end = found >= 0 && (newline < 0 || found < newline) ? found + 1 : newline < 0 ? source.length : newline
    }
    parts.push(source.slice(previous, match.index), source.slice(match.index, end).replace(/[^\r\n]/g, ' '))
    previous = tokens.lastIndex = end
  }
  return parts.join('') + source.slice(previous)
}

const keyValid = (key: string) => key.length > 0 && key.length <= 200 && !/[\s{},"\\%#\x00-\x1f]/.test(key)
const plain = (text: string, limit: number) => text.replace(/\\[a-zA-Z]+\s*/g, '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim().slice(0, limit)

/** Tolerant, bounded BibTeX/BibLaTeX indexing, not a TeX interpreter. */
export function parseBibliography(source: string, path: string): LatexCitation[] {
  const entries: LatexCitation[] = []
  if (source.length > 1024 * 1024) return entries
  const macros = new Map<string, string>()
  const header = /@([a-zA-Z]+)\s*([{(])/g
  let match: RegExpExecArray | null
  while (entries.length < 5000 && (match = header.exec(source))) {
    const type = match[1].toLowerCase()
    const close = match[2] === '{' ? '}' : ')'
    let at = header.lastIndex, depth = 0, quoted = false
    const start = at
    for (; at < source.length; at++) {
      const char = source[at]
      if (char !== '{' && char !== '}' && char !== '"' && char !== close) continue
      if (escapedAt(source, at)) continue
      if (char === '"' && depth === 0) quoted = !quoted
      if (quoted) continue
      if (char === '{') depth++
      else if (char === '}' && depth > 0) depth--
      else if (char === close && depth === 0) break
    }
    if (at === source.length) break
    header.lastIndex = at + 1
    if (type === 'comment' || type === 'preamble') continue
    const body = source.slice(start, at)
    const comma = body.indexOf(',')
    const key = body.slice(0, comma < 0 ? body.length : comma).trim()
    if (type !== 'string' && (!keyValid(key) || comma < 0)) continue
    const fields = new Map<string, string>()
    const field = /([a-zA-Z][\w-]*)\s*=\s*/g
    field.lastIndex = type === 'string' ? 0 : comma + 1
    let entry: RegExpExecArray | null
    while ((entry = field.exec(body))) {
      let p = field.lastIndex, value = ''
      do {
        while (/\s/.test(body[p] ?? '') && p < body.length) p++
        const open = body[p]
        if (open === '{' || open === '"') {
          const begin = ++p
          let nested = 0
          for (; p < body.length; p++) {
            if (body[p] !== '{' && body[p] !== '}' && body[p] !== '"') continue
            if (escapedAt(body, p)) continue
            if (body[p] === '{') nested++
            else if (body[p] === '}' && nested > 0) nested--
            else if (nested === 0 && body[p] === (open === '{' ? '}' : '"')) break
          }
          value += body.slice(begin, p++)
        } else {
          const token = /^[^\s,#}]+/.exec(body.slice(p))?.[0] ?? ''
          value += macros.get(token.toLowerCase()) ?? token
          p += token.length
        }
        while (p < body.length && /\s/.test(body[p])) p++
        if (body[p] !== '#') break
        p++
      } while (p < body.length)
      fields.set(entry[1].toLowerCase(), value.slice(0, 4000))
      field.lastIndex = Math.max(p, field.lastIndex)
    }
    if (type === 'string') { for (const [name, value] of fields) macros.set(name, value); continue }
    entries.push({ key, path, title: plain(fields.get('title') ?? '', 240),
      author: plain(fields.get('author') ?? fields.get('editor') ?? '', 160),
      year: plain(fields.get('year') ?? fields.get('date') ?? '', 32) })
  }
  return entries
}

export function sourceReferences(source: string, path: string) {
  const labels: Array<{ key: string; path: string }> = []
  const citations: LatexCitation[] = []
  if (source.length > 1024 * 1024) return { labels, citations }
  const clean = maskedLatex(source)
  for (const m of clean.matchAll(/\\label\s*\{([^{}]+)\}/g)) {
    if (keyValid(m[1])) labels.push({ key: m[1], path })
    if (labels.length >= 5000) break
  }
  for (const m of clean.matchAll(/\\bibitem\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g)) {
    if (keyValid(m[1])) citations.push({ key: m[1], path, title: '', author: '', year: '' })
    if (citations.length >= 5000) break
  }
  return { labels, citations }
}
