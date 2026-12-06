import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ConversationIndexer } from '../src/main/conversation-indexer'
import { RemoteConversationIndexer } from '../src/main/remote-conversation-indexer'
import { Store } from '../src/main/store'
import { TerminalManager } from '../src/main/terminal-manager'
import { encodePanePilotTmuxMetadata, panePilotTmuxMetadata } from '../src/main/tmux-metadata'

const tmux = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find(existsSync)
it.skipIf(!tmux)('verifies a real private tmux footer and exact archive without running Claude or touching the default server', async () => {
  const root = mkdtempSync(join(tmpdir(), 'panepilot-claude-tmux-'))
  const socket = `claude-identity-${randomUUID()}`
  const run = (args: string[]) => execFileSync(tmux!, ['-L', socket, '-f', '/dev/null', ...args], { encoding: 'utf8', timeout: 2000 })
  const store = new Store(root)
  let manager: TerminalManager | undefined
  try {
    store.syncConnections([])
    const project = store.createProject({ type: 'terminal', name: 'Synthetic', connectionId: 'local', folder: root, repositoryUrl: null })
    const session = store.createSession({ projectId: project.id, name: 'Synthetic Claude', profile: 'claude', backend: 'tmux',
      tmuxName: 'Synthetic Claude', dangerousMode: false, providerSessionName: null, customCommand: null })
    const id = randomUUID(), oldId = randomUUID(), archive = join(root, 'archives')
    mkdirSync(archive)
    for (const uuid of [id, oldId]) writeFileSync(join(archive, `${uuid}.jsonl`), JSON.stringify({
      type: 'user', sessionId: uuid, cwd: root, timestamp: session.createdAt, message: { content: 'Synthetic task only' }
    }))
    const wrapper = join(root, 'fixture-tmux')
    writeFileSync(wrapper, `#!/bin/sh\nexec '${tmux}' -L '${socket}' -f /dev/null "$@"\n`); chmodSync(wrapper, 0o700)
    const footer = `Opus 5.5 │ xhigh │ C 30% used │ W 61% left │ ${id}`
    run(['new-session', '-d', '-x', '100', '-y', '30', '-s', session.name, '-c', root,
      `printf '\\033[2J\\033[29;1H%s' '${footer}'; exec sleep 60`])
    const metadata = encodePanePilotTmuxMetadata(panePilotTmuxMetadata({ project, session, action: null, latexSection: null }))
    for (const [key, value] of Object.entries(metadata)) if (value != null) run(['set-option', '-t', `=${session.name}:`, key, value])
    for (let attempt = 0; attempt < 25; attempt++) {
      if (run(['capture-pane', '-p', '-t', `=${session.name}:`]).includes(id)) break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    manager = new TerminalManager(store, () => null, new ConversationIndexer([{ provider: 'claude', path: archive }]), new RemoteConversationIndexer())
    ;(manager as unknown as { tmuxPath: string }).tmuxPath = wrapper
    await manager.discoverSavedProviderSessions()
    expect(store.getSessionWithoutOutput(session.id)?.providerSessionId).toBe(id)
    const saved = run(['show-options', '-v', '-t', `=${session.name}:`, '@panepilot_provider_session_id']).trim()
    expect(Buffer.from(saved, 'base64url').toString('utf8')).toBe(id)
    expect(run(['display-message', '-p', '-t', `=${session.name}:`, '#{pane_current_command}']).trim()).toBe('sleep')
  } finally {
    manager?.shutdown(); store.close()
    try { run(['kill-server']) } catch { /* Already stopped, only the unique fixture socket is addressed. */ }
    rmSync(root, { recursive: true, force: true })
  }
})
