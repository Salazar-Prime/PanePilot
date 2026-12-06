import { describe, expect, it } from 'vitest'
import { claudeSessionIdFromScreen } from '../src/main/claude-session-status'

const ID = '541735d0-1fc6-4cb4-9877-e45206a58d3f'
const OTHER = 'dfe2b9eb-28b1-4ed7-a3bf-30e2f3708dc0'
const footer = (id = ID) => `  Opus 5.5 │ xhigh │ C 30% used │ W 61% left │ ${id}`

describe('Claude live footer identity', () => {
  it('reads the exact full UUID from the visible usage footer, including ANSI and ASCII separators', () => {
    expect(claudeSessionIdFromScreen(`Output mentions ${OTHER}\n${footer()}\n\n`)).toBe(ID)
    expect(claudeSessionIdFromScreen(`\x1b[32m${footer(ID.toUpperCase()).replaceAll('│', '|')}\x1b[0m`)).toBe(ID)
    expect(claudeSessionIdFromScreen(`Sonnet 5.0 │ Session ID: ${ID}`)).toBe(ID)
    expect(claudeSessionIdFromScreen(`Claude │ context: 30% used │ week: 61% left │ ${ID}`)).toBe(ID)
  })
  it('reads footers that show the hook-reported agent state', () => {
    for (const state of ['working', 'needs input', 'done', 'error', 'idle']) {
      expect(claudeSessionIdFromScreen(`Opus 5.5 │ ${state} │ xhigh │ C 30% used │ W 61% left │ ${ID}`)).toBe(ID)
    }
  })
  it('accepts an intact UUID wrapped onto the next footer row', () => {
    expect(claudeSessionIdFromScreen(`Opus 5.5 │ xhigh │ C 30% used │ W 61% left\n  ${ID}\n`)).toBe(ID)
  })
  it('never guesses from prose, prompts, truncated IDs, stale rows or conflicting footers', () => {
    expect(claudeSessionIdFromScreen(`Use session ID: ${ID}`)).toBeNull()
    expect(claudeSessionIdFromScreen(`❯ ${footer()}`)).toBeNull()
    expect(claudeSessionIdFromScreen(footer(ID.slice(0, 8) + '...'))).toBeNull()
    expect(claudeSessionIdFromScreen(`${footer()}\n${'\n'.repeat(12)}`)).toBeNull()
    expect(claudeSessionIdFromScreen(`${footer()}\n${footer(OTHER)}`)).toBeNull()
    expect(claudeSessionIdFromScreen(`${footer()} │ ${OTHER}`)).toBeNull()
  })
})
