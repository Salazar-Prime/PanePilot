const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi
const MODEL = /^\s*(?:[\[✳✻✽*]\s*)?(?:opus|sonnet|haiku|claude)\b/i
const CONTEXT = /\b(?:C|ctx|context)\s*:?\s*\d+(?:\.\d+)?%\s*(?:used|left|remaining)?/i
const WEEK = /\b(?:W|week(?:ly)?)\s*:?\s*\d+(?:\.\d+)?%\s*(?:used|left|remaining)?/i
const LABEL = /\bsession(?:\s+id)?\s*[:=]/i

/** Read only a recognizable current status footer, never arbitrary UUIDs in output. */
export function claudeSessionIdFromScreen(screen: string): string | null {
  const lines = screen.slice(-64 * 1024).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/\r?\n/).slice(-12)
  const found = new Set<string>()
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (!MODEL.test(line) || !/[│|]/.test(line)) continue
    if (!(CONTEXT.test(line) && WEEK.test(line)) && !LABEL.test(line)) continue
    // A narrow terminal may place the UUID alone on the following row.
    let footer = line
    const next = lines[index + 1]?.trim() ?? ''
    if (/^[│|\s]*[0-9a-f-]{36}[│|\s]*$/i.test(next)) footer += ` ${next}`
    const ids = [...footer.matchAll(UUID)].map(match => match[0].toLowerCase())
    if (ids.length > 1) return null
    for (const id of ids) found.add(id)
  }
  return found.size === 1 ? [...found][0] : null
}
