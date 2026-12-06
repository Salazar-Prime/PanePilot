import { useEffect, useRef, useState } from 'react'
import { Bot, Sparkles, TerminalSquare, X } from 'lucide-react'
import type { LaunchProfile, StartTerminalInput } from '@shared/types'
import { useModalEscape } from '../lib/modalEscape'
import { useModalShortcuts } from '../lib/modalShortcuts'

const profiles: Array<{ id: LaunchProfile; label: string; icon: typeof Bot }> = [
  { id: 'shell', label: 'Login shell', icon: TerminalSquare },
  { id: 'codex', label: 'Codex', icon: Sparkles },
  { id: 'claude', label: 'Claude Code', icon: Bot }
]

function ShortcutRailMarker({ number }: { number: number }) {
  return (
    <span className="launcher-shortcut-track" aria-hidden="true">
      <kbd className="modal-shortcut-hint">{number}</kbd>
    </span>
  )
}

interface Props {
  projectId: string
  onClose(): void
  onStart(input: StartTerminalInput): Promise<void>
}

export function TerminalLauncher({ projectId, onClose, onStart }: Props) {
  const dialogRef = useRef<HTMLElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const submittingRef = useRef(false)
  const [profile, setProfile] = useState<LaunchProfile>('codex')
  const [name, setName] = useState('')
  const [codexThreadId, setCodexThreadId] = useState('')
  const [claudeSessionId, setClaudeSessionId] = useState('')
  const [dangerousMode, setDangerousMode] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const isAgent = profile === 'codex' || profile === 'claude'
  const submitModifierLabel = navigator.platform.toLocaleLowerCase().includes('mac') ? 'Cmd' : 'Ctrl'
  const dangerousModeHelp = profile === 'codex'
    ? 'Codex will run without approvals or sandboxing. Only use in isolated or disposable environments.'
    : 'Claude Code will skip permission prompts. Only use in isolated or disposable environments.'
  useModalEscape(onClose, true, submitting)
  useModalShortcuts({
    dialogRef,
    onSubmit: () => formRef.current?.requestSubmit(),
    blocked: submitting
  })

  useEffect(() => {
    const focusNameInput = () => nameInputRef.current?.focus()
    const keepFocusInDialog = (event: FocusEvent) => {
      if (!(event.target instanceof Element) || !dialogRef.current) return
      const otherDialog = event.target.closest('[role="dialog"][aria-modal="true"]')
      if (otherDialog && otherDialog !== dialogRef.current) return
      if (!dialogRef.current.contains(event.target)) {
        focusNameInput()
      }
    }
    document.addEventListener('focusin', keepFocusInDialog)
    const frame = window.requestAnimationFrame(focusNameInput)
    return () => {
      document.removeEventListener('focusin', keepFocusInDialog)
      window.cancelAnimationFrame(frame)
    }
  }, [])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    setError('')
    try {
      await onStart({
        projectId,
        name: name.trim() || undefined,
        profile,
        codexThreadId:
          profile === 'codex' ? codexThreadId.trim() || undefined : undefined,
        claudeSessionId:
          profile === 'claude' ? claudeSessionId.trim() || undefined : undefined,
        dangerousMode: isAgent && dangerousMode
      })
      onClose()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        ref={dialogRef}
        className="modal launcher-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="launcher-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2 id="launcher-title" className="launcher-visually-hidden">New terminal</h2>
        <button className="icon-button launcher-close" onClick={onClose} aria-label="Close">
          <X size={17} />
        </button>
        <form ref={formRef} onSubmit={submit}>
          <div className="launcher-fields">
            <div className="launcher-shortcut-row launcher-name-row">
              <ShortcutRailMarker number={1} />
              <label className="field">
                <span>Terminal / tmux name</span>
                <input
                  ref={nameInputRef}
                  autoFocus
                  data-modal-shortcut
                  aria-keyshortcuts="Meta+1 Control+1"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Optional — PanePilot will choose a unique name"
                />
              </label>
            </div>
            <div className="profile-grid launcher-profile-group">
              {profiles.map((item, index) => {
                const Icon = item.icon
                return (
                  <div
                    key={item.id}
                    className={`launcher-shortcut-row launcher-profile-row ${profile === item.id ? 'selected' : ''}`}
                  >
                    <ShortcutRailMarker number={index + 2} />
                    <button
                      type="button"
                      data-modal-shortcut
                      aria-keyshortcuts={`Meta+${index + 2} Control+${index + 2}`}
                      aria-pressed={profile === item.id}
                      data-profile={item.id}
                      className={`profile-card ${profile === item.id ? 'selected' : ''}`}
                      onClick={() => setProfile(item.id)}
                    >
                      <Icon size={17} aria-hidden="true" />
                      <span>{item.label}</span>
                    </button>
                  </div>
                )
              })}
            </div>
            {isAgent && (
              <div className="launcher-shortcut-row launcher-thread-row">
                <ShortcutRailMarker number={5} />
                <label className="field">
                  <span>{profile === 'codex' ? 'Codex thread ID' : 'Claude session ID'}</span>
                  <input
                    data-modal-shortcut
                    aria-keyshortcuts="Meta+5 Control+5"
                    value={profile === 'codex' ? codexThreadId : claudeSessionId}
                    onChange={(event) => profile === 'codex'
                      ? setCodexThreadId(event.target.value)
                      : setClaudeSessionId(event.target.value)}
                    placeholder={`Paste a ${profile === 'codex' ? 'thread' : 'session'} ID to resume (optional)`}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                </label>
              </div>
            )}
            {isAgent && (
              <div className="launcher-shortcut-row launcher-danger-row">
                <ShortcutRailMarker number={6} />
                <label
                  className={`danger-option ${dangerousMode ? 'enabled' : ''}`}
                  title={dangerousModeHelp}
                >
                  <input
                    type="checkbox"
                    data-modal-shortcut
                    aria-describedby="launcher-yolo-warning"
                    aria-keyshortcuts="Meta+6 Control+6"
                    checked={dangerousMode}
                    onChange={(event) => setDangerousMode(event.target.checked)}
                  />
                  <strong>YOLO mode</strong>
                  <span id="launcher-yolo-warning" className="launcher-visually-hidden">
                    {dangerousModeHelp}
                  </span>
                </label>
              </div>
            )}
          </div>
          {error && <p className="form-error">{error}</p>}
          <div className="modal-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={onClose}
              title="Escape"
              aria-keyshortcuts="Escape"
            >
              Cancel <span className="launcher-button-shortcut" aria-hidden="true"><kbd>Esc</kbd></span>
            </button>
            <button
              type="submit"
              className="primary-button"
              disabled={submitting}
              title={`${submitModifierLabel} + Enter`}
              aria-keyshortcuts="Meta+Enter Control+Enter"
            >
              {submitting ? 'Starting…' : 'Start terminal'}
              <span className="launcher-submit-shortcut" aria-hidden="true">
                <kbd>{submitModifierLabel}</kbd>
                <span>+</span>
                <kbd>Enter</kbd>
              </span>
            </button>
          </div>
        </form>
      </section>
    </div>
  )
}
