import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import HeadlessXterm from '@xterm/headless'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentState, Connection, Project, TerminalSession } from '../src/shared/types'
import type { ListedTmuxSession } from '../src/main/tmux-metadata'
import { ConversationIndexer } from '../src/main/conversation-indexer'
import { RemoteConversationIndexer } from '../src/main/remote-conversation-indexer'
import { ScreenActivityDetector } from '../src/main/screen-activity-detector'
import { Store } from '../src/main/store'
import { TerminalManager } from '../src/main/terminal-manager'

interface FixtureRuntime {
  pty: { kill(): void }
  session: TerminalSession
  screen: InstanceType<typeof HeadlessXterm.Terminal>
  title: string
  detector: ScreenActivityDetector
  scanTimer: ReturnType<typeof setTimeout> | null
  connection: Connection
  claudeHooks?: boolean
}

interface Harness {
  runtimes: Map<string, unknown>
  scheduleScreenScan(runtime: FixtureRuntime): void
  readClaudeHookValue(runtime: FixtureRuntime): Promise<string | null>
  listTmuxSessions(connection: Connection): Promise<ListedTmuxSession[]>
  reconcileConnection(connection: Connection, projects: Project[]): Promise<number>
}

let root = ''
let store: Store
let manager: TerminalManager
let project: Project
let session: TerminalSession

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'panepilot-claude-hook-manager-'))
  const folder = join(root, 'project')
  mkdirSync(folder)
  store = new Store(root)
  store.syncConnections([])
  project = store.createProject({ type: 'terminal', name: 'Hooks', connectionId: 'local', folder, repositoryUrl: null })
  session = store.createSession({
    projectId: project.id, name: 'Claude', profile: 'claude', providerSessionName: null,
    customCommand: null, backend: 'tmux', tmuxName: 'Claude', dangerousMode: false
  })
  // A linked chat skips provider-ID discovery, which is not under test here.
  store.setSessionProviderId(session.id, 'claude', randomUUID())
  manager = new TerminalManager(store, () => null, new ConversationIndexer(), new RemoteConversationIndexer())
})

afterEach(() => {
  manager.shutdown()
  store.close()
  rmSync(root, { recursive: true, force: true })
})

const harness = () => manager as unknown as Harness
const state = (): AgentState => store.getSessionWithoutOutput(session.id)!.state
const local = () => store.getConnection('local')!
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('detached Claude chats', () => {
  function listing(agentState?: string): ListedTmuxSession[] {
    const current = store.getSessionWithoutOutput(session.id)!
    return [{
      tmuxId: '$1', name: 'Claude', attachedClients: 0, paneTitle: '✳ Claude Code',
      paneCurrentCommand: 'claude', paneDead: false,
      metadata: {
        terminalId: session.id, originProjectId: project.id, projectPath: project.folder,
        profile: 'claude', providerSessionId: current.providerSessionId, providerSessionName: null,
        createdAt: session.createdAt, dangerousMode: false, sessionKind: 'terminal', action: null, latex: null
      },
      ...(agentState ? { agentState } : {})
    }]
  }

  async function discover(agentState?: string): Promise<void> {
    harness().listTmuxSessions = async () => listing(agentState)
    await harness().reconcileConnection(local(), [store.getProjectForRuntime(project.id)!])
  }

  it('follows hook events and keeps an acknowledged response cleared', async () => {
    await discover('idle 100 1')
    expect(state()).toBe('idle')
    await discover('running 101 2')
    expect(state()).toBe('running')
    await discover('needs-input 102 3')
    expect(state()).toBe('needs-input')
    await discover('running 103 4')
    expect(state()).toBe('running')
    await discover('response-ready 104 5')
    expect(state()).toBe('response-ready')

    // Viewing the chat clears the alert; the unchanged hook value stays applied once.
    store.setSessionState(session.id, 'idle')
    await discover('response-ready 104 5')
    expect(state()).toBe('idle')

    await discover('needs-attention 105 6')
    expect(state()).toBe('needs-attention')
  })

  it('leaves chats without hook values to the existing rules', async () => {
    store.setSessionState(session.id, 'running')
    await discover(undefined)
    expect(state()).toBe('running')
    await discover('not a hook value')
    expect(state()).toBe('running')
  })

  it('does not re-raise an old outcome after a restart', async () => {
    await discover('response-ready 200 1')
    expect(state()).toBe('idle')
  })
})

describe('attached Claude chats', () => {
  async function attached(reads: Array<string | null>) {
    const screen = new HeadlessXterm.Terminal({ cols: 100, rows: 12, allowProposedApi: true })
    const runtime: FixtureRuntime = {
      pty: { kill: () => {} },
      session: store.getSessionWithoutOutput(session.id)!, screen, title: '',
      detector: new ScreenActivityDetector(), scanTimer: null, connection: local()
    }
    harness().runtimes.set(session.id, runtime)
    let readCount = 0
    harness().readClaudeHookValue = async () => {
      const value = reads[Math.min(readCount, reads.length - 1)]
      readCount += 1
      return value
    }
    const render = async (text: string, wait = 150) => {
      await new Promise<void>((resolve) => screen.write(`\x1b[2J\x1b[H${text}`, resolve))
      harness().scheduleScreenScan(runtime)
      await sleep(wait)
    }
    return { runtime, render, reads: () => readCount }
  }

  it('shows Working instantly and takes the outcome from the hook', async () => {
    const chat = await attached(['running 1 1', 'needs-input 2 2'])
    await chat.render('✻ Thinking… (3s · esc to interrupt)', 600)
    expect(state()).toBe('running')
    expect(chat.reads()).toBe(1)
    // Steady spinner updates do not trigger more reads.
    await chat.render('✻ Thinking… (4s · esc to interrupt)', 200)
    expect(chat.reads()).toBe(1)

    await chat.render('Should I continue?\n> ', 500)
    expect(state()).toBe('needs-input')
    expect(chat.runtime.claudeHooks).toBe(true)
    chat.runtime.screen.dispose()
  })

  it('waits for a late Stop hook instead of guessing', async () => {
    const chat = await attached(['running 1 1', 'running 1 1', 'response-ready 2 2'])
    await chat.render('esc to interrupt', 600)
    await chat.render('All done.', 500)
    expect(state()).toBe('running')
    await sleep(1_100)
    expect(state()).toBe('response-ready')
    chat.runtime.screen.dispose()
  })

  it('keeps an answered question until the hook proves work resumed', async () => {
    store.setSessionState(session.id, 'needs-input')
    const chat = await attached(['needs-input 1 1', 'running 2 2'])
    await chat.render('esc to interrupt', 600)
    expect(state()).toBe('needs-input')
    await sleep(1_600)
    expect(state()).toBe('running')
    chat.runtime.screen.dispose()
  })

  it('falls back to the screen for chats started without hooks', async () => {
    const chat = await attached([''])
    await chat.render('esc to interrupt', 600)
    expect(state()).toBe('running')
    expect(chat.runtime.claudeHooks).toBe(false)
    // Once known, later turns skip the tmux read entirely.
    await chat.render('Finished.', 200)
    expect(state()).toBe('needs-attention')
    expect(chat.reads()).toBe(1)
    chat.runtime.screen.dispose()
  })
})
