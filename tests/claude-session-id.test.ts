import { describe, expect, it } from 'vitest'
import { normalizeClaudeSessionId } from '../src/main/claude-session-id'

describe('Claude session IDs', () => {
  it('trims and normalizes an exact UUID', () => {
    expect(normalizeClaudeSessionId(' C216C634-00CF-4F27-924F-3AFD54DE0314 '))
      .toBe('c216c634-00cf-4f27-924f-3afd54de0314')
  })

  it('allows an omitted or blank ID for a fresh chat', () => {
    expect(normalizeClaudeSessionId()).toBeNull()
    expect(normalizeClaudeSessionId(' \n ')).toBeNull()
  })

  it.each(['latest', 'my-chat', 'c216c634', '--continue', 'agent-123',
    'c216c634-00cf-4f27-924f-3afd54de0314; echo unsafe'])('rejects non-session target %s', (value) => {
    expect(() => normalizeClaudeSessionId(value)).toThrow('Enter a valid Claude session ID (UUID).')
  })

  it('rejects non-string IPC values', () => {
    expect(() => normalizeClaudeSessionId(123 as unknown as string)).toThrow('valid Claude session ID')
  })
})
