import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  AGENT_STATE_OPTION,
  claudeHookCommand,
  claudeHookSettings,
  claudeHookTransition,
  parseClaudeHookEvent
} from '../src/main/claude-hook-status'
import { interactiveLoginCommand, launchCommand } from '../src/main/terminal-manager'
import {
  parseTmuxSessionList,
  tmuxMetadataShellCommand,
  tmuxSessionListArgs,
  type PanePilotTmuxMetadata
} from '../src/main/tmux-metadata'

const tmux = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find(existsSync)
const shells = ['/bin/sh', '/bin/bash', '/bin/dash', '/bin/zsh'].filter(existsSync)

function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

let root = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'panepilot-claude-hooks-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** A stand-in tmux that records each call and answers show-options. */
function fakeTmux(): { path: string; calls: () => string[][] } {
  const log = join(root, 'tmux-calls')
  const path = join(root, 'fake-tmux')
  writeFileSync(path, [
    '#!/bin/sh',
    `{ for a in "$@"; do printf '%s\\037' "$a"; done; printf '\\n'; } >> ${quote(log)}`,
    'case $1 in show-options) printf "%s\\n" "${FAKE_CURRENT:-}" ;; esac',
    'exit 0'
  ].join('\n'))
  chmodSync(path, 0o755)
  return {
    path,
    calls: () => existsSync(log)
      ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => line.split('\u001f').slice(0, -1))
      : []
  }
}

function runHook(
  command: string,
  payload: object | string,
  env: Record<string, string> = { TMUX_PANE: '%7' },
  shell = '/bin/sh'
): string {
  const baseEnv = { ...process.env }
  delete baseEnv.TMUX_PANE
  return execFileSync(shell, ['-c', command], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    env: { ...baseEnv, ...env },
    encoding: 'utf8',
    timeout: 10_000
  })
}

function recordedState(calls: string[][]): string | null {
  const set = calls.filter((call) => call[0] === 'set-option').at(-1)
  if (!set) return null
  expect(set.slice(0, 5)).toEqual(['set-option', '-q', '-t', '%7', AGENT_STATE_OPTION])
  expect(set[5]).toMatch(/^[a-z-]+ \d+ \d+$/)
  return set[5].split(' ')[0]
}

function stopPayload(message: string | undefined): object {
  return {
    session_id: randomUUID(),
    transcript_path: '/tmp/x.jsonl',
    cwd: '/tmp',
    hook_event_name: 'Stop',
    stop_hook_active: false,
    ...(message === undefined ? {} : { last_assistant_message: message }),
    background_tasks: [{ id: 'b1', note: 'a "quoted?" value' }]
  }
}

describe('Claude hook state parsing and transitions', () => {
  it('parses only values written by the hook script', () => {
    expect(parseClaudeHookEvent('running 1733500000 4242')).toEqual({ state: 'running', raw: 'running 1733500000 4242' })
    expect(parseClaudeHookEvent(' needs-input 1 2 \n')?.state).toBe('needs-input')
    for (const bad of ['', 'running', 'running 1', 'busy 1 2', 'running 1 2 3', 'running a b', null, undefined]) {
      expect(parseClaudeHookEvent(bad)).toBeNull()
    }
  })

  it('applies each new event once and never re-raises an acknowledged outcome', () => {
    expect(claudeHookTransition('running 10 1', undefined, 'idle')).toBe('running')
    expect(claudeHookTransition('running 10 1', 'running 10 1', 'idle')).toBeNull()
    expect(claudeHookTransition('response-ready 11 2', 'running 10 1', 'running')).toBe('response-ready')
    // The user viewed it (idle); polling the same value must not undo that.
    expect(claudeHookTransition('response-ready 11 2', 'response-ready 11 2', 'idle')).toBeNull()
    expect(claudeHookTransition('needs-input 12 3', 'response-ready 11 2', 'idle')).toBe('needs-input')
    expect(claudeHookTransition('running 13 4', 'needs-input 12 3', 'needs-input')).toBe('running')
    expect(claudeHookTransition('needs-attention 14 5', 'running 13 4', 'running')).toBe('needs-attention')
    expect(claudeHookTransition('running 15 6', 'needs-attention 14 5', 'needs-attention')).toBe('running')
  })

  it('only adopts an outcome on first sight when the turn still shows as active', () => {
    expect(claudeHookTransition('response-ready 1 1', undefined, 'running')).toBe('response-ready')
    expect(claudeHookTransition('response-ready 1 1', undefined, 'needs-input')).toBe('response-ready')
    expect(claudeHookTransition('response-ready 1 1', undefined, 'idle')).toBeNull()
    expect(claudeHookTransition('needs-attention 1 1', undefined, 'idle')).toBeNull()
    expect(claudeHookTransition('needs-input 1 1', undefined, 'idle')).toBe('needs-input')
    expect(claudeHookTransition('running 1 1', undefined, 'response-ready')).toBe('running')
  })

  it('treats idle as clearing only live work', () => {
    expect(claudeHookTransition('idle 2 2', 'running 1 1', 'running')).toBe('idle')
    expect(claudeHookTransition('idle 2 2', undefined, 'needs-input')).toBe('idle')
    expect(claudeHookTransition('idle 2 2', 'running 1 1', 'response-ready')).toBeNull()
    expect(claudeHookTransition('idle 2 2', undefined, 'idle')).toBeNull()
  })

  it('lets only live evidence revive an ended session', () => {
    expect(claudeHookTransition('running 3 3', undefined, 'completed')).toBe('running')
    expect(claudeHookTransition('needs-input 3 3', undefined, 'error')).toBe('needs-input')
    expect(claudeHookTransition('response-ready 3 3', 'running 1 1', 'completed')).toBeNull()
    expect(claudeHookTransition('idle 3 3', 'running 1 1', 'error')).toBeNull()
  })
})

describe('Claude hook settings', () => {
  it('registers one quiet command per lifecycle event', () => {
    const settings = JSON.parse(claudeHookSettings('/opt/homebrew/bin/tmux'))
    expect(Object.keys(settings)).toEqual(['hooks'])
    const hooks = settings.hooks as Record<string, Array<{ matcher?: string; hooks: Array<{ type: string; command: string; timeout: number }> }>>
    expect(Object.keys(hooks).sort()).toEqual([
      'Interrupt', 'Notification', 'PostToolUse', 'PreToolUse', 'SessionStart', 'Stop', 'StopFailure', 'UserPromptSubmit'
    ])
    const action = (event: string, index = 0) => hooks[event][index].hooks[0].command.split(' ').at(-1)
    expect(action('SessionStart')).toBe('idle')
    expect(hooks.SessionStart[0].matcher).toBe('startup|resume|clear')
    expect(action('UserPromptSubmit')).toBe('running')
    expect(action('PostToolUse')).toBe('running')
    expect(hooks.PreToolUse[0].matcher).toBe('AskUserQuestion|ExitPlanMode')
    expect(action('PreToolUse')).toBe('needs-input')
    expect(hooks.Notification.map((entry) => entry.matcher)).toEqual(['permission_prompt|elicitation_dialog', 'idle_prompt'])
    expect(action('Notification', 1)).toBe('idle-if-running')
    expect(action('Stop')).toBe('stop')
    expect(action('StopFailure')).toBe('needs-attention')
    expect(action('Interrupt')).toBe('idle')
    for (const entries of Object.values(hooks)) {
      for (const entry of entries) {
        expect(entry.hooks).toHaveLength(1)
        expect(entry.hooks[0]).toMatchObject({ type: 'command', timeout: 10 })
        expect(entry.hooks[0].command.startsWith('/bin/sh -c ')).toBe(true)
        expect(entry.hooks[0].command).toContain("'/opt/homebrew/bin/tmux'")
        // Interactive shells may expand history in some quoting layers.
        expect(entry.hooks[0].command).not.toContain('!')
      }
    }
  })

  it('passes the settings to Claude and keeps resume and bypass flags', () => {
    const settings = claudeHookSettings('/usr/bin/tmux')
    expect(launchCommand('claude', null, false, null, settings)).toBe(`exec claude --settings ${quote(settings)}`)
    expect(launchCommand('claude', null, true, 'a1b2', settings))
      .toBe(`exec claude --settings ${quote(settings)} --dangerously-skip-permissions --resume 'a1b2'`)
    expect(launchCommand('claude', null, true)).toBe('exec claude --dangerously-skip-permissions')
    expect(launchCommand('codex', null, false, null, settings)).not.toContain('--settings')
    expect(launchCommand('shell', null, false, null, settings)).not.toContain('--settings')
  })
})

describe('Claude hook script', () => {
  it.each([
    ['Done. All 42 tests pass.', 'response-ready'],
    ['Should I commit this?', 'needs-input'],
    ['I updated the parser.\n\nWant me to also add tests?**', 'needs-input'],
    ['Which approach do you prefer?\n\n1. Fast path\n2. Safe path\n- Something else', 'needs-input'],
    ['Pick one?\n\n' + Array.from({ length: 9 }, (_, i) => `${i + 1}. Option`).join('\n'), 'response-ready'],
    ['He asked "why?" earlier.\n\nI fixed it.', 'response-ready'],
    ['Could you run `npm test`?  \n\n  ', 'needs-input'],
    ['Tab\tand \u0007 bell, then a question for you?', 'needs-input'],
    ['Quoted ending: "is it ok?"', 'needs-input'],
    ['Windows line\r\nendings?\r\n', 'needs-input'],
    ['Unicode café ✓ résumé — done.', 'response-ready'],
    ['', 'response-ready'],
    [undefined, 'response-ready']
  ])('classifies a Stop message %#', (message, expected) => {
    const fake = fakeTmux()
    for (const shell of shells) {
      expect(runHook(claudeHookCommand(fake.path, 'stop'), stopPayload(message), { TMUX_PANE: '%7' }, shell)).toBe('')
      expect(recordedState(fake.calls()), `${shell}: ${message}`).toBe(expected)
    }
  })

  it('reads pretty-printed payloads too', () => {
    const fake = fakeTmux()
    runHook(claudeHookCommand(fake.path, 'stop'), JSON.stringify(stopPayload('Merge it?'), null, 2))
    expect(recordedState(fake.calls())).toBe('needs-input')
    runHook(claudeHookCommand(fake.path, 'stop'), JSON.stringify(stopPayload('Merged.'), null, 2))
    expect(recordedState(fake.calls())).toBe('response-ready')
  })

  it('classifies a large final message quickly', () => {
    const fake = fakeTmux()
    const message = `${'Lots of detail with "quotes" and \\ slashes.\n'.repeat(5_000)}Ready to deploy?`
    const started = Date.now()
    runHook(claudeHookCommand(fake.path, 'stop'), stopPayload(message))
    expect(recordedState(fake.calls())).toBe('needs-input')
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('records direct states and ignores unknown actions', () => {
    const fake = fakeTmux()
    for (const state of ['idle', 'running', 'needs-input', 'needs-attention'] as const) {
      runHook(claudeHookCommand(fake.path, state), { hook_event_name: 'X' })
      expect(recordedState(fake.calls())).toBe(state)
    }
    runHook(claudeHookCommand(fake.path, 'bogus' as never), {})
    expect(recordedState(fake.calls())).toBe('response-ready')
  })

  it('clears only a stale running state on the idle prompt', () => {
    const fake = fakeTmux()
    runHook(claudeHookCommand(fake.path, 'idle-if-running'), {}, { TMUX_PANE: '%7', FAKE_CURRENT: 'response-ready 1 1' })
    expect(fake.calls().map((call) => call[0])).toEqual(['show-options'])
    runHook(claudeHookCommand(fake.path, 'idle-if-running'), {}, { TMUX_PANE: '%7', FAKE_CURRENT: 'running 1 1' })
    expect(recordedState(fake.calls())).toBe('idle')
  })

  it('does nothing outside tmux and never fails the hook', () => {
    const fake = fakeTmux()
    expect(runHook(claudeHookCommand(fake.path, 'running'), {}, {})).toBe('')
    expect(fake.calls()).toEqual([])
    // A missing tmux binary is not an error for Claude.
    expect(runHook(claudeHookCommand(join(root, 'missing-tmux'), 'stop'), stopPayload('Ok?'))).toBe('')
  })
})

describe.skipIf(!tmux)('Claude hooks on a private tmux server', () => {
  it.each([
    ['local', false, false],
    ['ssh', false, false],
    ['ssh', true, false],
    ['ssh', true, true]
  ] as const)('survive full %s launch metadata (resume=%s, LaTeX=%s)', (connection, resume, latex) => {
    const socket = `claude-hooks-${randomUUID()}`
    const wrapper = join(root, 'fixture-tmux')
    writeFileSync(wrapper, `#!/bin/sh\nexec ${quote(tmux!)} -L ${quote(socket)} -f /dev/null "$@"\n`)
    chmodSync(wrapper, 0o755)
    // Never the real Claude: the fake comes first and the shell ignores profiles.
    const bin = join(root, 'bin')
    mkdirSync(bin)
    const argvFile = join(root, 'claude-argv')
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nprintf '%s\\0' "$@" > ${quote(argvFile)}\nexec sleep 30\n`)
    chmodSync(join(bin, 'claude'), 0o755)
    const fakeShell = join(root, 'fake-shell')
    writeFileSync(fakeShell, '#!/bin/sh\ncase $1 in -lic|-c) shift ;; esac\nexec /bin/sh -c "$1"\n')
    chmodSync(fakeShell, 0o755)
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:/usr/bin:/bin`, SHELL: fakeShell, HOME: root }
    delete env.TMUX
    delete env.TMUX_PANE
    const run = (args: string[]) => execFileSync(wrapper, args, { encoding: 'utf8', timeout: 5_000, env })
    const name = 'Claude hooks 🛠'
    const providerSessionId = resume ? randomUUID() : null
    const metadata: PanePilotTmuxMetadata = {
      terminalId: randomUUID(), originProjectId: randomUUID(), projectPath: root,
      profile: 'claude', providerSessionId, providerSessionName: null,
      createdAt: new Date().toISOString(), dangerousMode: true,
      sessionKind: latex ? 'latex-chat' : 'terminal', action: null,
      latex: latex ? {
        purpose: 'writing', scope: 'section', mode: 'edit', sectionId: randomUUID(),
        sectionSource: 'chapters/intro.tex', sectionTitle: 'Introduction 🛠', sectionLevel: 1
      } : null
    }
    try {
      const launch = launchCommand('claude', null, true, providerSessionId, claudeHookSettings(wrapper))
      const command = `(${tmuxMetadataShellCommand(metadata, undefined, false, wrapper)}) || true; ${
        connection === 'ssh' ? interactiveLoginCommand(launch) : launch
      }`
      // The real tmux command includes session metadata as well as the login
      // wrapper. Omitting metadata hid the remote "command too long" failure.
      // Leave headroom below tmux's roughly 16 KiB command-message limit.
      expect(Buffer.byteLength(command)).toBeLessThan(12 * 1024)
      const remoteCommand =
        `cd ${quote(root)} && exec ${quote(wrapper)} -u new-session -d -s ${quote(name)} ${quote(command)}`
      if (connection === 'ssh') {
        execFileSync('/bin/sh', ['-c', remoteCommand], { env, timeout: 5_000 })
      } else {
        run(['-u', 'new-session', '-d', '-s', name, '-c', root, command])
      }
      for (let attempt = 0; attempt < 100 && !existsSync(argvFile); attempt++) {
        execFileSync('/bin/sleep', ['0.05'])
      }
      const argv = readFileSync(argvFile, 'utf8').split('\0').slice(0, -1)
      expect(argv[0]).toBe('--settings')
      expect(argv[2]).toBe('--dangerously-skip-permissions')
      expect(argv[1]).toBe(claudeHookSettings(wrapper))
      expect(argv.slice(3)).toEqual(resume ? ['--resume', providerSessionId] : [])
      const hooks = JSON.parse(argv[1]).hooks

      const pane = run(['display-message', '-p', '-t', `=${name}:`, '#{pane_id}']).trim()
      const listed = () => parseTmuxSessionList(run(tmuxSessionListArgs())).find((item) => item.name === name)
      expect(listed()?.metadata).toEqual(metadata)
      expect(listed()?.agentState).toBeUndefined()

      runHook(hooks.UserPromptSubmit[0].hooks[0].command, { prompt: 'hi' }, { TMUX_PANE: pane })
      expect(parseClaudeHookEvent(listed()?.agentState)?.state).toBe('running')
      runHook(hooks.Stop[0].hooks[0].command, stopPayload('Shall I push it?'), { TMUX_PANE: pane })
      const stopped = listed()?.agentState
      expect(parseClaudeHookEvent(stopped)?.state).toBe('needs-input')
      expect(run(['show-options', '-qv', '-t', `=${name}:`, AGENT_STATE_OPTION]).trim()).toBe(stopped)
    } finally {
      try { run(['kill-server']) } catch { /* Only the unique fixture socket is addressed. */ }
    }
  }, 20_000)
})
