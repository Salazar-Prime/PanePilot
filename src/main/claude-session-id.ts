const CLAUDE_SESSION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function normalizeClaudeSessionId(value?: string): string | null {
  if (value === undefined) return null
  if (typeof value !== 'string') {
    throw new Error('Enter a valid Claude session ID (UUID).')
  }
  const sessionId = value.trim()
  if (!sessionId) return null
  if (!CLAUDE_SESSION_ID_PATTERN.test(sessionId)) {
    throw new Error('Enter a valid Claude session ID (UUID).')
  }
  return sessionId.toLowerCase()
}
