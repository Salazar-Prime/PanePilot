import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Archive,
  Clipboard,
  FileText,
  Files,
  Flag,
  FolderInput,
  History,
  MessageSquareText,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  TerminalSquare,
  Trash2,
  X
} from 'lucide-react'
import type { TerminalSession } from '@shared/types'
import type {
  ProjectFileOpenRequest,
  TerminalFileTarget
} from '../lib/terminalFileLinks'
import { isAttentionState } from '../lib/status'
import { useActiveTabVisibility } from '../lib/useActiveTabVisibility'
import { archivedTerminals, requestTerminalArchive } from '../lib/terminalArchive'
import type { ProjectWorkspaceProps } from '../projectTypeRegistry'
import {
  type ProjectShortcutAction,
  useProjectShortcuts
} from '../lib/projectShortcuts'
import {
  clampTerminalTabDrop,
  type TabDropEdge,
  useTerminalTabOrder
} from '../lib/terminalTabOrder'
import { shouldOfferTmuxReconnect } from '../lib/terminalTransport'
import { tmuxOptionsCommand } from '../lib/tmuxCommands'
import {
  createWorkspaceDestination,
  type WorkspaceTabId
} from '../lib/workspaceHistory'
import { ChatHistoryPanel } from './ChatHistoryPanel'
import { ActionsPanel } from './ActionsPanel'
import { LastActionTool } from './LastActionTool'
import { FilesPanel } from './FilesPanel'
import { HistoryPanel } from './HistoryPanel'
import { ManagedTerminal } from './ManagedTerminal'
import { NotesPanel } from './NotesPanel'
import {
  ProjectShortcutGuide,
  ShortcutKeytip
} from './ProjectShortcutGuide'
import { RenameDialog } from './RenameDialog'
import { StatusDot } from './StatusDot'
import { StatusWorkspaceNav } from './StatusWorkspaceNav'
import { TerminalLauncher } from './TerminalLauncher'
import { TerminalArchiveButton } from './TerminalArchiveButton'
import {
  TerminalProfileIcon
} from './TerminalProfileIcon'

type WorkspaceTab =
  | 'terminal'
  | 'actions'
  | 'notes'
  | 'files'
  | 'chats'
  | 'activity'

const terminalWorkspaceTabs = new Set<WorkspaceTab>([
  'terminal',
  'actions',
  'notes',
  'files',
  'chats',
  'activity'
])

function isTerminalWorkspaceTab(tab: WorkspaceTabId): tab is WorkspaceTab {
  return terminalWorkspaceTabs.has(tab as WorkspaceTab)
}

export function TerminalProjectWorkspace({
  project,
  connection,
  workspaceActive = true,
  workspaceFocused = true,
  terminalSurfaceCache,
  selectedSessionId,
  launchTerminalRequest,
  openSessionRequest,
  workspaceTabRequest,
  terminalTransportStates,
  openSessionIds,
  onOpenSession,
  onCloseSession,
  onSessionSelected,
  onLaunchTerminalRequestHandled,
  onOpenSessionRequestHandled,
  onWorkspaceTabRequestHandled,
  onWorkspaceDestinationVisited,
  onSwapPanes,
  onTransferSession,
  onShowArchivedTerminals,
  onSelectSession,
  onChanged
}: ProjectWorkspaceProps) {
  const [tab, setTab] = useState<WorkspaceTab>('terminal')
  const [actionSessionRequest, setActionSessionRequest] = useState<{ id: number; sessionId: string } | null>(null)
  const [showLauncher, setShowLauncher] = useState(false)
  const [openFileRequest, setOpenFileRequest] =
    useState<ProjectFileOpenRequest | null>(null)
  const [renameTarget, setRenameTarget] = useState<TerminalSession | null>(null)
  const [menu, setMenu] = useState<{ sessionId: string; top: number; left: number } | null>(
    null
  )
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null)
  const pendingStartedSessionId = useRef<string | null>(null)
  const [tabDropTarget, setTabDropTarget] = useState<{
    targetId: string
    edge: TabDropEdge
  } | null>(null)
  const terminalSessions = useMemo(
    () =>
      project.sessions.filter(
        (session) => !session.archived && session.kind === 'terminal'
      ),
    [project.sessions]
  )
  const { orderedSessions: allSessions, moveTab } = useTerminalTabOrder(
    project.id,
    terminalSessions
  )
  const openTabs = useMemo(
    () => allSessions.filter((session) => openSessionIds.has(session.id)),
    [allSessions, openSessionIds]
  )
  const openPinnedTabIds = useMemo(
    () =>
      new Set(
        openTabs
          .filter((session) => session.pinned)
          .map((session) => session.id)
      ),
    [openTabs]
  )
  const closedSessions = useMemo(
    () => allSessions.filter((session) => !openSessionIds.has(session.id)),
    [allSessions, openSessionIds]
  )
  const activeSession =
    openTabs.find((session) => session.id === selectedSessionId) ?? openTabs[0]
  const terminalTabsRef = useActiveTabVisibility(activeSession?.id,
    JSON.stringify([tab, openTabs.map(({ id, name }) => [id, name])]))
  const archivedCount = archivedTerminals(project).length

  function selectWorkspaceTab(nextTab: WorkspaceTab) {
    setTab(nextTab)
  }
  const shortcutActions: ProjectShortcutAction[] = [
    {
      key: 't',
      label: 'Terminals',
      active: tab === 'terminal',
      run: () => selectWorkspaceTab('terminal')
    },
    {
      key: 'a',
      label: 'Actions',
      active: tab === 'actions',
      run: () => selectWorkspaceTab('actions')
    },
    {
      key: 'n',
      label: 'Notes',
      active: tab === 'notes',
      run: () => selectWorkspaceTab('notes')
    },
    {
      key: 'f',
      label: 'Files',
      active: tab === 'files',
      run: () => selectWorkspaceTab('files')
    },
    {
      key: 'c',
      label: 'Chats',
      active: tab === 'chats',
      run: () => selectWorkspaceTab('chats')
    },
    {
      key: 'h',
      label: 'Activity',
      active: tab === 'activity',
      run: () => selectWorkspaceTab('activity')
    },
    ...(onSwapPanes
      ? [{ key: 's', label: 'Swap panes', run: onSwapPanes }]
      : [])
  ]
  const shortcutSessions = openTabs.map((session) => ({
    id: session.id,
    label: session.name
  }))
  const projectShortcuts = useProjectShortcuts({
    scopeId: project.id,
    actions: shortcutActions,
    sessions: shortcutSessions,
    activeSessionId: activeSession?.id ?? null,
    numberTarget: tab === 'files' ? 'files' : 'sessions',
    onSelectSession: (id) => selectSession(id, false)
  })
  const renderedTerminalViews = useMemo(() => {
    const currentSessions = new Map(
      project.sessions.map((session) => [session.id, session])
    )
    const retained = (terminalSurfaceCache?.views ?? []).flatMap((view) => {
      if (view.projectId !== project.id) return []
      const current = currentSessions.get(view.session.id)
      return current && !current.archived
        ? [{ ...view, projectFolder: project.folder, session: current }]
        : []
    })
    // Inactive workspaces receive no selection and fall back to their first tab.
    // Only the visible workspace may add a surface before the cache is updated.
    if (!workspaceActive || !activeSession || retained.some((view) => view.session.id === activeSession.id)) {
      return retained
    }
    return [
      ...retained,
      {
        projectId: project.id,
        projectFolder: project.folder,
        session: activeSession
      }
    ]
  }, [
    activeSession,
    project.folder,
    project.id,
    project.sessions,
    terminalSurfaceCache?.views,
    workspaceActive
  ])

  useEffect(() => {
    if (!workspaceActive || !activeSession) return
    if (activeSession.id !== selectedSessionId) onSelectSession(activeSession.id)
  }, [activeSession?.id, workspaceActive])

  useEffect(() => {
    const pending = pendingStartedSessionId.current
    if (!pending) return
    if (!workspaceActive) {
      pendingStartedSessionId.current = null
      return
    }
    // Wait until the project refresh contains the new session and the launch
    // dialog has closed; otherwise the old tab or modal can reclaim focus.
    if (showLauncher || !terminalSessions.some((session) => session.id === pending)) return
    pendingStartedSessionId.current = null
    selectWorkspaceTab('terminal')
    onSessionSelected(pending)
    onOpenSession(pending)
    onSelectSession(pending)
  }, [project.sessions, showLauncher, workspaceActive])

  useEffect(() => {
    if (!workspaceActive) return
    const session = tab === 'terminal' ? activeSession : null
    onWorkspaceDestinationVisited(
      createWorkspaceDestination({
        project,
        tab,
        sessionId: session?.id,
        sessionName: session?.name
      })
    )
  }, [
    activeSession?.id,
    activeSession?.name,
    activeSession?.state,
    onWorkspaceDestinationVisited,
    project.icon,
    project.id,
    project.name,
    project.type,
    tab,
    workspaceActive
  ])

  // Seed every non-archived terminal as "open" the first time this project is
  // encountered, so existing sessions keep showing as tabs the way they always
  // have. Deliberately keyed on project.id only: once the user starts closing
  // tabs, allSessions having zero open members again must not re-seed them.
  useEffect(() => {
    if (allSessions.length === 0) return
    const hasAnyOpen = allSessions.some((session) => openSessionIds.has(session.id))
    if (hasAnyOpen) return
    for (const session of allSessions) onOpenSession(session.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id])

  useEffect(() => {
    if (!workspaceActive || !activeSession || !terminalSurfaceCache) return
    terminalSurfaceCache.retain({
      projectId: project.id,
      projectFolder: project.folder,
      session: activeSession
    })
  }, [
    activeSession,
    project.folder,
    project.id,
    terminalSurfaceCache?.retain,
    workspaceActive
  ])

  useEffect(() => {
    if (!workspaceActive) return
    setShowLauncher(false)
    setDraggingTabId(null)
    setTabDropTarget(null)
  }, [project.id, workspaceActive])

  useEffect(() => {
    if (!workspaceActive || launchTerminalRequest == null) return
    setShowLauncher(true)
    onLaunchTerminalRequestHandled(launchTerminalRequest)
  }, [launchTerminalRequest, onLaunchTerminalRequestHandled, workspaceActive])

  useEffect(() => {
    if (!workspaceActive || openSessionRequest == null) return
    selectWorkspaceTab('terminal')
    onOpenSessionRequestHandled(openSessionRequest)
  }, [openSessionRequest, onOpenSessionRequestHandled, workspaceActive])

  useEffect(() => {
    if (!workspaceActive || workspaceTabRequest == null) return
    if (isTerminalWorkspaceTab(workspaceTabRequest.tab)) {
      if (workspaceTabRequest.tab === 'actions') setActionSessionRequest(workspaceTabRequest.sessionId
        ? { id: workspaceTabRequest.id, sessionId: workspaceTabRequest.sessionId } : null)
      selectWorkspaceTab(workspaceTabRequest.tab)
    }
    onWorkspaceTabRequestHandled(workspaceTabRequest.id)
  }, [
    onWorkspaceTabRequestHandled,
    workspaceActive,
    workspaceTabRequest
  ])

  useEffect(() => {
    setOpenFileRequest(null)
  }, [project.id])

  useEffect(() => {
    if (!menu) return
    function closeMenu(event: MouseEvent) {
      const target = event.target as HTMLElement
      if (!target.closest('.terminal-menu-portal, .tab-menu-button')) setMenu(null)
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setMenu(null)
    }
    document.addEventListener('mousedown', closeMenu)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', closeMenu)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [menu])

  async function selectSession(id: string, revealSidebar = true) {
    selectWorkspaceTab('terminal')
    onSessionSelected(id, { revealSidebar })
    onOpenSession(id)
    onSelectSession(id)
  }

  async function startTerminal(input: Parameters<typeof window.projectConsole.terminals.start>[0]) {
    const session = await window.projectConsole.terminals.start(input)
    pendingStartedSessionId.current = session.id
    try {
      await onChanged()
    } catch (error) {
      pendingStartedSessionId.current = null
      throw error
    }
  }

  function openFile(target: TerminalFileTarget) {
    setOpenFileRequest((current) => ({
      ...target,
      projectId: project.id,
      requestId: (current?.requestId ?? 0) + 1
    }))
    selectWorkspaceTab('files')
  }

  async function rename(session: TerminalSession) {
    setMenu(null)
    setRenameTarget(session)
  }

  async function applyRename(name: string) {
    if (!renameTarget) return
    await window.projectConsole.terminals.rename(renameTarget.id, name)
    await onChanged()
  }

  async function togglePin(session: TerminalSession) {
    setMenu(null)
    await window.projectConsole.terminals.setPinned(session.id, !session.pinned)
    await onChanged()
  }

  async function toggleFlag(session: TerminalSession) {
    setMenu(null)
    await window.projectConsole.terminals.setFlagged(
      session.id,
      !session.flagged
    )
    await onChanged()
  }

  async function detach(session: TerminalSession) {
    setMenu(null)
    if (
      !window.confirm(
        `Detach “${session.name}”? Its tmux session will keep running.`
      )
    )
      return
    await window.projectConsole.terminals.stop(session.id)
    await onChanged()
  }

  async function reconnect(session: TerminalSession) {
    setMenu(null)
    selectWorkspaceTab('terminal')
    onSessionSelected(session.id)
    onOpenSession(session.id)
    onSelectSession(session.id)
    await window.projectConsole.terminals.retryAttach(session.id, 100, 30)
    await onChanged()
  }

  async function resumeAgent(session: TerminalSession) {
    setMenu(null)
    await window.projectConsole.terminals.resumeAgent(session.id)
    selectWorkspaceTab('terminal')
    onSessionSelected(session.id)
    onOpenSession(session.id)
    onSelectSession(session.id)
    await onChanged()
  }

  async function forceReload(session: TerminalSession) {
    setMenu(null)
    await window.projectConsole.terminals.forceReloadAgent(session.id)
    selectWorkspaceTab('terminal')
    onSessionSelected(session.id)
    onOpenSession(session.id)
    onSelectSession(session.id)
    await onChanged()
  }

  async function permanentlyDelete(session: TerminalSession) {
    if (
      !window.confirm(
        `Close and permanently delete “${session.name}” and its saved terminal output? Agent conversation archives will not be deleted.`
      )
    )
      return
    await window.projectConsole.terminals.delete(session.id)
    await onChanged()
  }

  async function archive(session: TerminalSession) {
    setMenu(null)
    if (!(await requestTerminalArchive(session))) return
    onCloseSession(session.id)
    await onChanged()
  }

  function run(action: Promise<void>) {
    void action.catch((caught: unknown) => {
      window.alert(caught instanceof Error ? caught.message : String(caught))
    })
  }

  return (
    <div className="project-workspace" ref={projectShortcuts.rootRef}>
      <StatusWorkspaceNav active={workspaceActive && workspaceFocused}>
      <nav className="workspace-tabs" aria-label="Project tools">
        <button className={tab === 'terminal' ? 'active' : ''} onClick={() => selectWorkspaceTab('terminal')}>
          <TerminalSquare size={15} />
          Terminals
          <ShortcutKeytip value="T" open={projectShortcuts.open} />
        </button>
        <LastActionTool project={project} active={tab === 'actions'} onOpen={() => selectWorkspaceTab('actions')}
          onChanged={onChanged} keytip={<ShortcutKeytip value="A" open={projectShortcuts.open} />} />
        <button className={tab === 'notes' ? 'active' : ''} onClick={() => selectWorkspaceTab('notes')}>
          <FileText size={15} />
          Notes
          <ShortcutKeytip value="N" open={projectShortcuts.open} />
        </button>
        <button className={tab === 'files' ? 'active' : ''} onClick={() => selectWorkspaceTab('files')}>
          <Files size={15} />
          Files
          <ShortcutKeytip value="F" open={projectShortcuts.open} />
        </button>
        <button className={tab === 'chats' ? 'active' : ''} onClick={() => selectWorkspaceTab('chats')}>
          <MessageSquareText size={15} />
          LLM Chats
          <ShortcutKeytip value="C" open={projectShortcuts.open} />
        </button>
        <button className={tab === 'activity' ? 'active' : ''} onClick={() => selectWorkspaceTab('activity')}>
          <History size={15} />
          Activity
          <ShortcutKeytip value="H" open={projectShortcuts.open} />
        </button>
      </nav>
      </StatusWorkspaceNav>

      <ProjectShortcutGuide
        open={projectShortcuts.open}
        projectName={project.name}
        actions={shortcutActions}
        sessions={shortcutSessions}
        activeSessionId={activeSession?.id ?? null}
      />

      {tab === 'terminal' && (
        <section className="terminal-workspace">
          <div className="terminal-tabs">
            <div className="terminal-tabs-scroll" ref={terminalTabsRef}>
              {openTabs.map((session, index) => (
                <div
                  key={session.id}
                  data-active-tab={activeSession?.id === session.id}
                  className={`terminal-tab ${
                    activeSession?.id === session.id ? 'active' : ''
                  } ${session.pinned ? 'pinned-tab' : ''} ${
                    draggingTabId === session.id ? 'dragging' : ''
                  } ${
                    tabDropTarget?.targetId === session.id
                      ? `drop-${tabDropTarget.edge}`
                      : ''
                  } ${isAttentionState(session.state) ? 'attention-state' : ''}`}
                  draggable
                  aria-grabbed={draggingTabId === session.id}
                  onDragStart={(event) => {
                    if (
                      (event.target as HTMLElement).closest(
                        '.tab-menu-button, .tab-reconnect-button, .tab-close-button'
                      )
                    ) {
                      event.preventDefault()
                      return
                    }
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData(
                      'application/x-panepilot-terminal-tab',
                      session.id
                    )
                    setDraggingTabId(session.id)
                    setTabDropTarget(null)
                  }}
                  onDragOver={(event) => {
                    if (!draggingTabId || draggingTabId === session.id) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = 'move'
                    const bounds = event.currentTarget.getBoundingClientRect()
                    const edge =
                      event.clientX < bounds.left + bounds.width / 2
                        ? 'before'
                        : 'after'
                    setTabDropTarget(
                      clampTerminalTabDrop(
                        openTabs.map((item) => item.id),
                        draggingTabId,
                        session.id,
                        edge,
                        openPinnedTabIds
                      )
                    )
                  }}
                  onDrop={(event) => {
                    event.preventDefault()
                    if (draggingTabId && tabDropTarget) {
                      moveTab(
                        draggingTabId,
                        tabDropTarget.targetId,
                        tabDropTarget.edge
                      )
                    }
                    setDraggingTabId(null)
                    setTabDropTarget(null)
                  }}
                  onDragEnd={() => {
                    setDraggingTabId(null)
                    setTabDropTarget(null)
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    setMenu({
                      sessionId: session.id,
                      top: event.clientY,
                      left: event.clientX
                    })
                  }}
                >
                  <ShortcutKeytip
                    value={String(index + 1)}
                    open={projectShortcuts.open && index < 9}
                  />
                  <button
                    className="terminal-tab-select"
                    onClick={() => void selectSession(session.id)}
                    // The unsafe state lives in the status bar now — it only
                    // matters for the terminal you are actually looking at, and
                    // a badge on every tab crowded out the session names.
                    title={
                      session.dangerousMode
                        ? `${session.name} — permission checks disabled · drag to reorder`
                        : `${session.name} — drag to reorder`
                    }
                  >
                    <StatusDot state={session.state} compact />
                    <TerminalProfileIcon
                      profile={session.profile}
                      className="terminal-profile-icon"
                    />
                    {session.pinned && <Pin className="pinned-indicator" size={10} />}
                    <span>{session.name}</span>
                  </button>
                  {shouldOfferTmuxReconnect(
                    project,
                    session,
                    terminalTransportStates[session.id]
                  ) && (
                      <button
                        className="tab-reconnect-button"
                        aria-label={`Reconnect ${session.name} to tmux`}
                        title="Reconnect to tmux"
                        onClick={() => run(reconnect(session))}
                      >
                        <RefreshCw size={12} />
                      </button>
                    )}
                  <div className="tab-hover-actions">
                    <button
                      className="tab-menu-button"
                      aria-label={`Actions for ${session.name}`}
                      aria-expanded={menu?.sessionId === session.id}
                      onClick={(event) => {
                        const bounds = event.currentTarget.getBoundingClientRect()
                        setMenu((current) =>
                          current?.sessionId === session.id
                            ? null
                            : {
                                sessionId: session.id,
                                top: bounds.bottom + 5,
                                left: Math.max(8, bounds.right - 150)
                              }
                        )
                      }}
                    >
                      <MoreHorizontal size={14} />
                    </button>
                    <button
                      className="tab-close-button"
                      aria-label={`Close ${session.name} tab`}
                      title="Close tab (tmux session keeps running)"
                      onClick={(event) => {
                        event.stopPropagation()
                        onCloseSession(session.id)
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
            {archivedCount > 0 && onShowArchivedTerminals && <TerminalArchiveButton strip={terminalTabsRef}
              revision={JSON.stringify([project.id, activeSession?.id, openTabs.map(({ id, name }) => [id, name])])}
              count={archivedCount} onClick={() => onShowArchivedTerminals(project.id)} />}
          </div>

          {activeSession ? (
            <div className="terminal-surface-cache">
              {renderedTerminalViews.map((view) => (
                <div
                  className={`terminal-surface ${
                    workspaceActive && view.session.id === activeSession.id
                      ? 'active'
                      : ''
                  }`}
                  key={view.session.id}
                  aria-hidden={
                    !workspaceActive || view.session.id !== activeSession.id
                  }
                >
                  <ManagedTerminal
                    session={view.session}
                    active={
                      workspaceActive && view.session.id === activeSession.id
                    }
                    projectFolder={view.projectFolder}
                    onOpenFile={openFile}
                  />
                </div>
              ))}
            </div>
          ) : allSessions.length > 0 ? (
            <div className="terminal-empty">
              <div className="empty-orbit">
                <TerminalSquare size={31} />
              </div>
              <span className="eyebrow">ALL TABS CLOSED</span>
              <h2>No terminal open</h2>
              <p>
                Reopen one below, or start a new terminal in{' '}
                <strong>{project.name}</strong>.
              </p>
              <button className="primary-button" onClick={() => setShowLauncher(true)}>
                <Plus size={16} /> New terminal
              </button>
              <div className="archived-list">
                <span>{closedSessions.length} closed</span>
                {closedSessions.map((session) => (
                  <div key={session.id}>
                    <StatusDot state={session.state} compact />
                    <span>{session.name}</span>
                    <button onClick={() => void selectSession(session.id)}>
                      <RotateCcw size={13} /> Open
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="terminal-empty">
              <div className="empty-orbit">
                <TerminalSquare size={31} />
              </div>
              <span className="eyebrow">READY WHEN YOU ARE</span>
              <h2>Start your first terminal</h2>
              <p>
                Run a shell, Codex, or Claude Code in{' '}
                <strong>{project.name}</strong>.
              </p>
              <button className="primary-button" onClick={() => setShowLauncher(true)}>
                <Plus size={16} /> New terminal
              </button>
            </div>
          )}
        </section>
      )}
      {tab === 'actions' && (
        <ActionsPanel
          project={project}
          sessionRequest={actionSessionRequest}
          onSessionRequestHandled={(id) => setActionSessionRequest((current) => current?.id === id ? null : current)}
          onChanged={onChanged}
          onOpenFile={openFile}
        />
      )}
      <div
        className={`workspace-panel-cache ${tab === 'notes' ? 'active' : ''}`}
        aria-hidden={tab !== 'notes'}
      >
        <NotesPanel
          key={project.id}
          project={project}
          onOpenFile={openFile}
        />
      </div>
      <div
        className={`workspace-panel-cache ${tab === 'files' ? 'active' : ''}`}
        aria-hidden={tab !== 'files'}
      >
        <FilesPanel
          project={project}
          openFileRequest={openFileRequest}
          onChanged={onChanged}
        />
      </div>
      {tab === 'chats' && <ChatHistoryPanel project={project} />}
      {tab === 'activity' && <HistoryPanel project={project} />}
      {menu &&
        createPortal(
          <div
            className="popover-menu terminal-menu-portal"
            style={{ top: menu.top, left: menu.left }}
          >
            {(() => {
              const session = openTabs.find((item) => item.id === menu.sessionId)
              if (!session) return null
              const providerSessionReference = session.providerSessionId
              return (
                <>
                  <button onClick={() => run(rename(session))}>
                    <Pencil size={14} /> Rename
                  </button>
                  <button onClick={() => run(togglePin(session))}>
                    {session.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                    {session.pinned ? 'Unpin' : 'Pin'}
                  </button>
                  <button onClick={() => run(toggleFlag(session))}>
                    <Flag
                      size={14}
                      fill={session.flagged ? 'currentColor' : 'none'}
                    />
                    {session.flagged ? 'Remove flag' : 'Flag for later'}
                  </button>
                  {onTransferSession && (
                    <button
                      onClick={() => {
                        setMenu(null)
                        onTransferSession(session)
                      }}
                    >
                      <FolderInput size={14} /> Transfer to project
                    </button>
                  )}
                  {providerSessionReference && (
                    <button
                      onClick={() =>
                        run(
                          window.projectConsole.system.copyText(
                            providerSessionReference
                          )
                        )
                      }
                    >
                      <Clipboard size={14} />
                      Copy {session.profile === 'claude' ? 'Claude session' : 'Codex thread'} ID
                    </button>
                  )}
                  {['shell', 'codex', 'claude'].includes(session.profile) && (
                    <button onClick={() => run(forceReload(session))}>
                      <RefreshCw size={14} /> Force reload
                    </button>
                  )}
                  {session.tmuxName && (
                    <button
                      onClick={() =>
                        run(
                          window.projectConsole.system.copyText(
                            tmuxOptionsCommand(connection, session.tmuxName!)
                          )
                        )
                      }
                    >
                      <Clipboard size={14} />
                      Copy tmux options command
                    </button>
                  )}
                  {!['completed', 'error'].includes(session.state) ? (
                    <button onClick={() => run(detach(session))}>
                      <Square size={13} /> Detach
                    </button>
                  ) : (
                    <>
                      {['codex', 'claude'].includes(session.profile) &&
                        providerSessionReference && (
                        <button onClick={() => run(resumeAgent(session))}>
                          <RotateCcw size={14} /> Resume{' '}
                          {session.profile === 'claude' ? 'Claude' : 'Codex'} chat
                        </button>
                      )}
                    </>
                  )}
                  <button onClick={() => run(archive(session))}>
                    <Archive size={14} /> Archive terminal
                  </button>
                  <button
                    className="danger-text"
                    onClick={() => run(permanentlyDelete(session))}
                  >
                    <Trash2 size={14} /> Delete
                  </button>
                </>
              )
            })()}
          </div>,
          document.body
        )}
      {showLauncher && (
        <TerminalLauncher
          projectId={project.id}
          onClose={() => setShowLauncher(false)}
          onStart={startTerminal}
        />
      )}
      {renameTarget && (
        <RenameDialog
          title={`Rename ${renameTarget.name}`}
          eyebrow="TERMINAL NAME"
          label="Terminal and tmux session name"
          initialValue={renameTarget.name}
          description="PanePilot will rename the terminal and its tmux session together."
          maxLength={80}
          onClose={() => setRenameTarget(null)}
          onRename={applyRename}
        />
      )}
    </div>
  )
}
