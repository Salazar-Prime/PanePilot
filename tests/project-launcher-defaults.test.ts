import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('new project and agent launcher defaults', () => {
  it('focuses the project path field and keeps terminal focus from stealing it', () => {
    const source = readFileSync('src/renderer/src/components/NewProjectDialog.tsx', 'utf8')
    expect(source).toContain("document.addEventListener('focusin', keepFocusInDialog)")
    expect(source).toContain('folderInputRef.current?.focus()')
    expect(source.match(/ref=\{folderInputRef\}/g)).toHaveLength(2)
  })

  it('focuses the new terminal name and keeps the background terminal from stealing it', () => {
    const source = readFileSync('src/renderer/src/components/TerminalLauncher.tsx', 'utf8')
    expect(source).toContain('ref={dialogRef}')
    expect(source).toContain('ref={nameInputRef}')
    expect(source).toContain('autoFocus')
    expect(source).toContain('nameInputRef.current?.focus()')
    expect(source).toContain("document.addEventListener('focusin', keepFocusInDialog)")
    expect(source).toContain("document.removeEventListener('focusin', keepFocusInDialog)")
    expect(source).toContain('if (!dialogRef.current.contains(event.target))')
  })

  it('numbers terminal launcher controls and submits through its form shortcut', () => {
    const source = readFileSync('src/renderer/src/components/TerminalLauncher.tsx', 'utf8')
    expect(source).toContain('useModalShortcuts({')
    expect(source).toContain('onSubmit: () => formRef.current?.requestSubmit()')
    expect(source).toContain('blocked: submitting')
    expect(source).toContain('if (submittingRef.current) return')
    expect(source).toContain('aria-keyshortcuts="Meta+1 Control+1"')
    expect(source).toContain('aria-keyshortcuts={`Meta+${index + 2} Control+${index + 2}`}')
    expect(source).toContain("const isAgent = profile === 'codex' || profile === 'claude'")
    expect(source).toContain('aria-keyshortcuts="Meta+5 Control+5"')
    expect(source).toContain('aria-keyshortcuts="Meta+6 Control+6"')
    expect(source).toContain('<ShortcutRailMarker number={6} />')
    expect(source.match(/data-modal-shortcut/g)).toHaveLength(4)
    expect(source).toContain('useModalEscape(onClose, true, submitting)')
  })

  it('places shortcuts in a left rail and spells out the submit keys', () => {
    const source = readFileSync('src/renderer/src/components/TerminalLauncher.tsx', 'utf8')
    const styles = readFileSync('src/renderer/src/styles.css', 'utf8')
    expect(source).toContain('className="launcher-shortcut-track"')
    expect(source).toContain('className="launcher-shortcut-row launcher-name-row"')
    expect(source).toContain('className="launcher-shortcut-row launcher-danger-row"')
    expect(source).toContain('<kbd>{submitModifierLabel}</kbd>')
    expect(source).toContain('<kbd>Enter</kbd>')
    expect(source).not.toContain('⌘↵')
    expect(styles).toContain('.launcher-modal .profile-grid {\n  grid-template-columns: 1fr;')
  })

  it('starts new Codex and LaTeX chats with visible permission bypass checked', () => {
    for (const component of ['TerminalLauncher', 'LatexChatLauncher']) {
      const source = readFileSync(`src/renderer/src/components/${component}.tsx`, 'utf8')
      expect(source).toContain('const [dangerousMode, setDangerousMode] = useState(true)')
      expect(source).toContain('checked={dangerousMode}')
    }
    const source = readFileSync('src/renderer/src/components/TerminalLauncher.tsx', 'utf8')
    const latexSource = readFileSync('src/renderer/src/components/LatexChatLauncher.tsx', 'utf8')
    expect(source).toContain('YOLO mode')
    expect(source).toContain('Only use in isolated or disposable environments.')
    expect(latexSource).toContain('Disable permission checks')
    expect(source).toContain('dangerousMode: isAgent && dangerousMode')
  })

  it('selects a new terminal only after its project refresh and launcher dismissal', () => {
    const source = readFileSync('src/renderer/src/components/TerminalProjectWorkspace.tsx', 'utf8')
    expect(source).toContain('pendingStartedSessionId.current = session.id')
    expect(source).toContain('if (showLauncher || !terminalSessions.some((session) => session.id === pending)) return')
    expect(source).toContain('onSelectSession(pending)')
  })
})
