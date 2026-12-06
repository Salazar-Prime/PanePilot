import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as pty from 'node-pty'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RemoteConversationIndexer } from '../src/main/remote-conversation-indexer'
import { Store } from '../src/main/store'
import { TerminalManager } from '../src/main/terminal-manager'

const subprocess = vi.hoisted(() => ({ execFile: vi.fn() }))
vi.mock('node-pty', () => ({ spawn: vi.fn() }))
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: subprocess.execFile })
}))
const ID = '541735d0-1fc6-4cb4-9877-e45206a58d3f'
const OTHER = 'dfe2b9eb-28b1-4ed7-a3bf-30e2f3708dc0'

describe('Claude terminal identity', () => {
  let root: string, store: Store, manager: TerminalManager, projectId: string, sessionId: string
  let screen: string, proofId: string, proofPath: string, changedProof: boolean
  let dataListener: ((data: string) => void) | undefined
  const localFind = vi.fn(), remoteFind = vi.fn()
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'panepilot-claude-terminal-')); store = new Store(root)
    store.syncConnections(['fixture-host'])
    projectId = store.createProject({ type: 'terminal', name: 'Fixture', connectionId: 'local', folder: root, repositoryUrl: null }).id
    const remote = new RemoteConversationIndexer(); remote.findProviderSessionId = remoteFind
    manager = new TerminalManager(store, () => null, { findProviderSessionId: localFind }, remote)
    const internals = manager as unknown as { tmuxPath: string; remoteTmuxPaths: Map<string, string> }
    internals.tmuxPath = '/fixture/tmux'; internals.remoteTmuxPaths.set('ssh:fixture-host', '/fixture/tmux')
    const session = store.createSession({ projectId, name: 'Claude fixture', profile: 'claude', backend: 'tmux', tmuxName: 'Claude fixture',
      dangerousMode: false, providerSessionName: null, customCommand: null })
    sessionId = session.id; proofId = sessionId; proofPath = root; changedProof = false
    screen = `Opus 5.5 │ xhigh │ C 30% used │ W 61% left │ ${ID}`
    dataListener = undefined
    localFind.mockResolvedValue(ID); remoteFind.mockResolvedValue(ID)
    subprocess.execFile.mockImplementation(async (_file, args: string[]) => {
      const command = args.join(' ')
      if (command.includes('capture-pane')) {
        const proof = `${proofId}\tclaude\t${Buffer.from(proofPath).toString('base64url')}\t%1\t123`
        return { stdout: `${proof}\n${screen}\n${changedProof ? proof + 'changed' : proof}\n`, stderr: '' }
      }
      if (command.includes('kill-session')) return { stdout: '', stderr: '' }
      if (command.includes('has-session')) throw Object.assign(new Error('No fixture session'), { code: 1 })
      return { stdout: '', stderr: '' }
    })
    vi.mocked(pty.spawn).mockImplementation(() => ({
      pid: 1, cols: 100, rows: 30, process: 'fixture', handleFlowControl: false,
      onData: (listener: (data: string) => void) => { dataListener = listener; return { dispose() {} } }, onExit: () => ({ dispose() {} }),
      write() {}, resize() {}, kill() {}, pause() {}, resume() {}, clear() {}
    }))
    vi.stubEnv('SHELL', '')
  })
  afterEach(() => { manager.shutdown(); store.close(); rmSync(root, { recursive: true, force: true }); vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.clearAllMocks() })

  function remoteProject() {
    store.setSessionState(sessionId, 'completed')
    store.deleteSession(sessionId)
    projectId = store.createProject({ type: 'terminal', name: 'Remote', connectionId: 'ssh:fixture-host', folder: '/srv/project', repositoryUrl: null }).id
    const session = store.createSession({ projectId, name: 'Remote Claude', profile: 'claude', backend: 'tmux', tmuxName: 'Remote Claude',
      dangerousMode: false, providerSessionName: null, customCommand: null })
    sessionId = session.id; proofId = sessionId; proofPath = '/srv/project'
  }

  it.each(['local', 'ssh'] as const)('links only the live %s footer ID and mirrors it without launching a provider', async kind => {
    if (kind === 'ssh') remoteProject()
    await manager.discoverSavedProviderSessions()
    expect(store.getSessionWithoutOutput(sessionId)?.providerSessionId).toBe(ID)
    const find = kind === 'local' ? localFind : remoteFind
    expect(find).toHaveBeenCalledOnce()
    expect(find.mock.calls[0].at(-1)).toBe(ID)
    expect(subprocess.execFile.mock.calls.some(([, args]) => (args as string[]).join(' ').includes('@panepilot_provider_session_id'))).toBe(true)
    expect(pty.spawn).not.toHaveBeenCalled()
  })

  it.each(['body-only', 'foreign-id', 'foreign-path', 'changed-pane'] as const)('does not link when capture proof fails: %s', async failure => {
    if (failure === 'body-only') screen = `The session ID is ${ID}`
    if (failure === 'foreign-id') proofId = OTHER
    if (failure === 'foreign-path') proofPath = '/elsewhere'
    if (failure === 'changed-pane') changedProof = true
    await manager.discoverSavedProviderSessions()
    expect(store.getSessionWithoutOutput(sessionId)?.providerSessionId).toBeNull()
    expect(localFind).not.toHaveBeenCalled()
  })

  it('does not silently replace a previously linked provider ID', async () => {
    store.setSessionProviderId(sessionId, 'claude', OTHER)
    await manager.discoverSavedProviderSessions()
    expect(store.getSessionWithoutOutput(sessionId)?.providerSessionId).toBe(OTHER)
    expect(subprocess.execFile).not.toHaveBeenCalled()
  })

  it('uses the attached headless screen and restarts discovery after an idle first prompt', async () => {
    vi.useFakeTimers()
    const session = await manager.start({ projectId, profile: 'claude', dangerousMode: false })
    const runtime = (manager as unknown as { runtimes: Map<string, { providerAttempts: number; providerTimer: ReturnType<typeof setTimeout> | null }> }).runtimes.get(session.id)!
    if (runtime.providerTimer) clearTimeout(runtime.providerTimer)
    runtime.providerTimer = null; runtime.providerAttempts = 45
    dataListener?.(`\x1b[2J\x1b[1;1HProse references ${OTHER}\x1b[29;1H${screen}`)
    await vi.advanceTimersByTimeAsync(1400)
    expect(store.getSessionWithoutOutput(session.id)?.providerSessionId).toBe(ID)
    expect(subprocess.execFile.mock.calls.some(([, args]) => (args as string[]).join(' ').includes('capture-pane'))).toBe(false)
  })

  it('discards a late archive result after the tab was removed', async () => {
    let finish!: (id: string) => void
    localFind.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const pending = manager.discoverSavedProviderSessions()
    while (!finish) await new Promise(resolve => setTimeout(resolve, 1))
    store.setSessionState(sessionId, 'completed'); store.deleteSession(sessionId); finish(ID)
    await expect(pending).resolves.toBeUndefined()
    expect(store.getSessionWithoutOutput(sessionId)).toBeNull()
  })

  it('bounds startup captures when many older Claude tabs are still unlinked', async () => {
    screen = 'No recognizable session footer'
    for (let index = 0; index < 20; index++) store.createSession({ projectId, name: `Older Claude ${index}`,
      profile: 'claude', backend: 'tmux', tmuxName: `Older Claude ${index}`, dangerousMode: false,
      providerSessionName: null, customCommand: null })
    await manager.discoverSavedProviderSessions()
    expect(subprocess.execFile.mock.calls.filter(([, args]) => (args as string[]).join(' ').includes('capture-pane'))).toHaveLength(2)
    expect(localFind).not.toHaveBeenCalled()
  })

})
