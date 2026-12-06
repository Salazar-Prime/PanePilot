import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ConversationIndexer } from '../src/main/conversation-indexer'
import { RemoteConversationIndexer } from '../src/main/remote-conversation-indexer'

const ID = '541735d0-1fc6-4cb4-9877-e45206a58d3f'
const OLD = 'dfe2b9eb-28b1-4ed7-a3bf-30e2f3708dc0'
const NOW = '2026-12-06T15:00:00Z'
const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('exact Claude archive discovery', () => {
  it.each(['local', 'ssh'] as const)('%s never links a recently updated older chat, including before the new chat has messages', async kind => {
    const root = mkdtempSync(join(tmpdir(), 'panepilot-claude-discovery-')); roots.push(root)
    const conversations: Array<Record<string, unknown>> = []
    const write = (id: string, cwd: string, timestamp: string, parent?: string) => {
      conversations.push({ provider: 'claude', providerSessionId: id, workingDirectory: cwd, updatedAt: timestamp,
        ...(parent ? { parentProviderSessionId: parent } : {}), title: 'Synthetic chat', messages: [{ role: 'user', content: 'Synthetic message' }] })
      const directory = parent ? join(root, parent, 'subagents') : root
      mkdirSync(directory, { recursive: true })
      writeFileSync(join(directory, `${parent ? 'agent-' : ''}${id}.jsonl`), JSON.stringify({ type: 'user', sessionId: id,
        cwd, timestamp, message: { content: 'Synthetic message' }, ...(parent ? { agentId: id } : {}) }))
    }
    write(OLD, '/project', '2026-12-06T14:59:59Z')
    const local = new ConversationIndexer([{ provider: 'claude', path: root }])
    const remote = new RemoteConversationIndexer({ executeRemoteScript: async () => Buffer.from(JSON.stringify({ conversations, codexSessions: [] })).toString('base64') })
    const find = (hint: string | null, folder = '/project', excluded = new Set<string>()) => kind === 'local'
      ? local.findProviderSessionId('claude', folder, NOW, excluded, hint)
      : remote.findProviderSessionId('claude', 'synthetic', folder, NOW, excluded, hint)
    expect(await find(null)).toBeNull()
    expect(await find(ID)).toBeNull()
    // An old resumed conversation is valid when its exact live footer says so;
    // creation/update timestamps must not disqualify that exact identity.
    write(ID, '/project', '2025-01-01T00:00:00Z')
    expect(await find(ID.toUpperCase())).toBe(ID)
    expect(await find(OLD)).toBe(OLD)
    expect(await find(ID.slice(0, 8))).toBeNull()
    expect(await find(ID, '/other')).toBeNull()
    expect(await find(ID, '/project', new Set([ID]))).toBeNull()
    const child = 'a41735d0-1fc6-4cb4-9877-e45206a58d3f'
    write(child, '/project', NOW, ID)
    expect(await find(child)).toBeNull()
  })
})
