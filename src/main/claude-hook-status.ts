import type { AgentState } from '../shared/types'

/**
 * Session-scoped tmux option that Claude Code hooks write in chats PanePilot
 * launches. Its value is `<state> <unix-seconds> <hook-pid>`; the trailing
 * token makes each hook event distinct, so PanePilot can tell a new event
 * from one it has already applied (for example after the user acknowledged a
 * response). Status lines may read the same option to show the state.
 */
export const AGENT_STATE_OPTION = '@panepilot_agent_state'

export type ClaudeHookState =
  | 'idle'
  | 'running'
  | 'needs-input'
  | 'response-ready'
  | 'needs-attention'

/** What a hook asks the shell script to record. */
type HookAction = ClaudeHookState | 'stop' | 'idle-if-running'

const HOOK_EVENT = /^(idle|running|needs-input|response-ready|needs-attention) \d{1,12} \d{1,10}$/

/**
 * Classifies the Stop payload's `last_assistant_message` without a JSON
 * parser, so it runs on any host with POSIX awk. It reads the final
 * non-empty line, skipping a short trailing list of options, and reports
 * `needs-input` when that line ends with a question mark. It must contain no
 * single quote or exclamation mark: it is nested in several shell layers.
 */
const STOP_CLASSIFIER = String.raw`{ d = d $0 "\n" }
END {
  if (match(d, /"last_assistant_message"[ \t\r\n]*:[ \t\r\n]*"/) == 0) { print "response-ready"; exit }
  s = substr(d, RSTART + RLENGTH)
  match(s, /^([^"\\]|\\.)*/)
  v = substr(s, 1, RLENGTH)
  if (length(v) > 4000) v = substr(v, length(v) - 3999)
  gsub(/\\r/, "", v); gsub(/\\t/, " ", v); gsub(/\\n/, "\n", v)
  gsub(/\\u[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]/, " ", v)
  gsub(/\\"/, "\"", v)
  n = split(v, lines, "\n")
  items = 0
  for (j = n; j >= 1; j--) {
    t = lines[j]
    sub(/[ \t]+$/, "", t)
    if (t == "") continue
    if (items < 8 && t ~ /^[ \t]*([-*+]|[0-9]+[.)]|[A-Za-z][.)])[ \t]/) { items++; continue }
    while (t ~ /[*_` + '`' + String.raw`")]$/) t = substr(t, 1, length(t) - 1)
    if (t ~ /[?]$/) print "needs-input"; else print "response-ready"
    exit
  }
  print "response-ready"
}`

function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * Shared state writer, with `$1` = tmux path and `$2` = action.
 * Each caller consumes the hook payload first. The writer prints nothing
 * (UserPromptSubmit and SessionStart output would otherwise reach the model)
 * and exits 0 so a missing tmux never surfaces as a hook error in the chat.
 */
const HOOK_STATE_SCRIPT = [
  '[ -n "${TMUX_PANE:-}" ] || exit 0',
  'case $s in',
  `  idle-if-running) c=$("$t" show-options -qv -t "$TMUX_PANE" ${AGENT_STATE_OPTION} 2>/dev/null); case $c in running*) s=idle ;; *) exit 0 ;; esac ;;`,
  '  idle|running|needs-input|response-ready|needs-attention) ;;',
  '  *) s=response-ready ;;',
  'esac',
  `"$t" set-option -q -t "$TMUX_PANE" ${AGENT_STATE_OPTION} "$s $(date +%s) $$" >/dev/null 2>&1`,
  'exit 0'
].join('\n')

export function claudeHookCommand(tmuxPath: string, action: HookAction): string {
  // Only Stop needs the message classifier. Repeating it in every callback
  // bloats --settings past tmux's command-message limit once SSH login quoting
  // and PanePilot's initial session metadata are included.
  const script = [
    't=$1; e=$2',
    action === 'stop'
      ? `s=$(LC_ALL=C awk ${quote(STOP_CLASSIFIER)} 2>/dev/null)`
      : 'cat >/dev/null 2>&1; s=$e',
    HOOK_STATE_SCRIPT
  ].join('\n')
  return `/bin/sh -c ${quote(script)} panepilot-agent-state ${quote(tmuxPath)} ${action}`
}

/**
 * Settings passed to `claude --settings` for one PanePilot-launched chat.
 * They add hooks for that process only; the user's own settings files are
 * not read or changed, and Claude merges these hooks with any of theirs.
 *
 * - Prompt submitted, or a tool finished after an answer: running.
 * - Permission prompt, MCP question, AskUserQuestion, plan approval: needs input.
 * - Turn finished: needs input when it ends with a question, else response ready.
 * - API failure ended the turn: needs attention.
 * - Esc/denial ended the turn (Interrupt): idle. Older Claude releases without
 *   that event fall back to the idle prompt, which only clears a stale running.
 * - Startup, resume, or /clear: idle.
 */
export function claudeHookSettings(tmuxPath: string): string {
  const entry = (action: HookAction, matcher?: string) => ({
    ...(matcher ? { matcher } : {}),
    hooks: [{ type: 'command', command: claudeHookCommand(tmuxPath, action), timeout: 10 }]
  })
  return JSON.stringify({
    hooks: {
      SessionStart: [entry('idle', 'startup|resume|clear')],
      UserPromptSubmit: [entry('running')],
      PreToolUse: [entry('needs-input', 'AskUserQuestion|ExitPlanMode')],
      PostToolUse: [entry('running', '*')],
      Notification: [
        entry('needs-input', 'permission_prompt|elicitation_dialog'),
        entry('idle-if-running', 'idle_prompt')
      ],
      Stop: [entry('stop')],
      StopFailure: [entry('needs-attention')],
      Interrupt: [entry('idle')]
    }
  })
}

export function parseClaudeHookEvent(
  raw: string | null | undefined
): { state: ClaudeHookState; raw: string } | null {
  const value = raw?.trim() ?? ''
  const match = value.match(HOOK_EVENT)
  return match ? { state: match[1] as ClaudeHookState, raw: value } : null
}

/**
 * Maps the latest hook event to a PanePilot state change, or null for none.
 *
 * `previousRaw` is the last value this PanePilot process observed for the
 * session (undefined after a restart). An unchanged value is never applied
 * twice, so acknowledging a response is not undone by the next poll. On
 * first sight only live states, or an outcome of a turn PanePilot still
 * shows as working, are adopted; an old outcome the user already cleared
 * stays cleared.
 */
export function claudeHookTransition(
  raw: string | null | undefined,
  previousRaw: string | undefined,
  stored: AgentState
): AgentState | null {
  const event = parseClaudeHookEvent(raw)
  if (!event || event.raw === previousRaw) return null
  const { state } = event
  const active = stored === 'running' || stored === 'needs-input'
  if (stored === 'completed' || stored === 'error') {
    return state === 'running' || state === 'needs-input' ? state : null
  }
  if (state === 'idle') return active ? 'idle' : null
  if (previousRaw === undefined && (state === 'response-ready' || state === 'needs-attention')) {
    return active ? state : null
  }
  return state === stored ? null : state
}

export function claudeHookMessage(name: string, state: AgentState): string | undefined {
  switch (state) {
    case 'running': return `${name} is working.`
    case 'needs-input': return `${name} needs your input.`
    case 'response-ready': return `${name} finished its latest turn.`
    case 'needs-attention': return `${name} stopped because of an error.`
    case 'idle': return `${name} stopped.`
    default: return undefined
  }
}
