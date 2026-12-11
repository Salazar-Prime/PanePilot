import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
import type { TerminalDropProgress } from '../shared/terminalDrops'
import type { AppUpdateState } from '../shared/appUpdates'
import type {
  ConnectGoogleDriveInput,
  CreateLatexCommentInput,
  CreatePortForwardInput,
  CreateProjectInput,
  CreateProjectActionInput,
  LatexChatMode,
  PrintLatexPdfInput,
  ProjectConsoleApi,
  ProjectFolderSelectionPurpose,
  SendLatexInlineEditInput,
  StartLatexChatInput,
  StartTerminalInput,
  TerminalDataEvent,
  TerminalMetadataEvent,
  TerminalStateEvent,
  TerminalTransportEvent,
  UpdateLatexProjectInput,
  UpdateProjectActionInput
} from '../shared/types'

const api: ProjectConsoleApi = {
  remoteBrowser: { open: input => ipcRenderer.invoke('remote-browser:open', input) },
  powerSaving: {
    get: () => ipcRenderer.invoke('power-saving:get'),
    save: (settings) => ipcRenderer.invoke('power-saving:save', settings),
    memory: () => ipcRenderer.invoke('power-saving:memory'),
    onChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, state: import('../shared/powerSaving').PowerSavingState) => listener(state)
      ipcRenderer.on('power-saving:changed', handler)
      return () => ipcRenderer.removeListener('power-saving:changed', handler)
    }
  },
  markdownViewer: {
    list: () => ipcRenderer.invoke('markdown-viewer:list'),
    get: (id) => ipcRenderer.invoke('markdown-viewer:get', id),
    fromClipboard: () => ipcRenderer.invoke('markdown-viewer:clipboard'),
    openFile: () => ipcRenderer.invoke('markdown-viewer:open-file'),
    remove: (id) => ipcRenderer.invoke('markdown-viewer:remove', id)
  },
  updates: {
    get: () => ipcRenderer.invoke('updates:get'),
    check: () => ipcRenderer.invoke('updates:check'),
    restart: () => ipcRenderer.invoke('updates:restart'),
    onChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, state: AppUpdateState) => listener(state)
      ipcRenderer.on('updates:changed', handler)
      return () => ipcRenderer.removeListener('updates:changed', handler)
    }
  },
  quickNotes: {
    get: () => ipcRenderer.invoke('quick-notes:get'),
    save: (document) => ipcRenderer.invoke('quick-notes:save', document)
  },
  terminalDrops: {
    drop: async (sessionId, files) => {
      const paths = files.map((file) => webUtils.getPathForFile(file))
      if (paths.some((path) => !path)) throw new Error('Save the image or file to your computer before dropping it.')
      return ipcRenderer.invoke('terminal-drops:drop', sessionId, paths)
    },
    list: () => ipcRenderer.invoke('terminal-drops:list'),
    onProgress: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: TerminalDropProgress) => listener(progress)
      ipcRenderer.on('terminal-drops:progress', handler)
      return () => ipcRenderer.removeListener('terminal-drops:progress', handler)
    }
  },
  connections: {
    list: () => ipcRenderer.invoke('connections:list'),
    refresh: () => ipcRenderer.invoke('connections:refresh'),
    test: (connectionId: string) => ipcRenderer.invoke('connections:test', connectionId)
  },
  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    get: (projectId: string) => ipcRenderer.invoke('projects:get', projectId),
    create: (input: CreateProjectInput) => ipcRenderer.invoke('projects:create', input),
    rename: (projectId: string, name: string) =>
      ipcRenderer.invoke('projects:rename', projectId, name),
    setIcon: (projectId: string, icon: string | null) =>
      ipcRenderer.invoke('projects:set-icon', projectId, icon),
    link: (projectId: string, linkedProjectId: string) =>
      ipcRenderer.invoke('projects:link', projectId, linkedProjectId),
    unlink: (projectId: string, linkedProjectId: string) =>
      ipcRenderer.invoke('projects:unlink', projectId, linkedProjectId),
    archive: (projectId: string) => ipcRenderer.invoke('projects:archive', projectId),
    restore: (projectId: string) => ipcRenderer.invoke('projects:restore', projectId),
    delete: (projectId: string) => ipcRenderer.invoke('projects:delete', projectId),
    updateRepository: (projectId: string, url: string | null) =>
      ipcRenderer.invoke('projects:update-repository', projectId, url),
    chooseFolder: (purpose?: ProjectFolderSelectionPurpose) =>
      ipcRenderer.invoke('projects:choose-folder', purpose),
    openRepository: (url: string) => ipcRenderer.invoke('projects:open-repository', url)
  },
  git: {
    status: (projectId: string) => ipcRenderer.invoke('git:status', projectId),
    repositoryVisibility: (projectId: string) =>
      ipcRenderer.invoke('git:repository-visibility', projectId),
    commits: (projectId: string, offset?: number, limit?: number, tipHash?: string) =>
      ipcRenderer.invoke('git:commits', projectId, offset, limit, tipHash),
    branches: (projectId: string) => ipcRenderer.invoke('git:branches', projectId)
  },
  terminals: {
    setVisible: (sessionId, viewId, visible) => ipcRenderer.send('terminals:set-visible', sessionId, viewId, visible),
    preview: (sessionId: string) => ipcRenderer.invoke('terminals:preview', sessionId),
    subagents: (sessionId: string) => ipcRenderer.invoke('terminals:subagents', sessionId),
    subagentSummary: (sessionId: string) => ipcRenderer.invoke('terminals:subagent-summary', sessionId),
    start: (input: StartTerminalInput) => ipcRenderer.invoke('terminals:start', input),
    discover: (connectionId?: string) =>
      ipcRenderer.invoke('terminals:discover', connectionId),
    attach: (sessionId: string, cols: number, rows: number, consumerId?: string) =>
      ipcRenderer.invoke('terminals:attach', sessionId, cols, rows, consumerId),
    acknowledgeOutput: (sessionId: string, consumerId: string, generation: string, sequence: number) =>
      ipcRenderer.send('terminals:acknowledge-output', sessionId, consumerId, generation, sequence),
    unsubscribeOutput: (sessionId: string, consumerId: string) =>
      ipcRenderer.send('terminals:unsubscribe-output', sessionId, consumerId),
    retryAttach: (sessionId: string, cols: number, rows: number) =>
      ipcRenderer.invoke('terminals:retry-attach', sessionId, cols, rows),
    write: (sessionId: string, data: string) =>
      ipcRenderer.invoke('terminals:write', sessionId, data),
    captureBuffer: (sessionId: string) =>
      ipcRenderer.invoke('terminals:capture-buffer', sessionId),
    resize: (sessionId: string, cols: number, rows: number) =>
      ipcRenderer.invoke('terminals:resize', sessionId, cols, rows),
    acknowledge: (sessionId: string) => ipcRenderer.invoke('terminals:acknowledge', sessionId),
    resumeAgent: (sessionId: string) =>
      ipcRenderer.invoke('terminals:resume-agent', sessionId),
    forceReloadAgent: (sessionId: string) =>
      ipcRenderer.invoke('terminals:force-reload-agent', sessionId),
    rename: (sessionId: string, name: string) =>
      ipcRenderer.invoke('terminals:rename', sessionId, name),
    transfer: (sessionId: string, targetProjectId: string) =>
      ipcRenderer.invoke('terminals:transfer', sessionId, targetProjectId),
    setPinned: (sessionId: string, pinned: boolean) =>
      ipcRenderer.invoke('terminals:set-pinned', sessionId, pinned),
    setFlagged: (sessionId: string, flagged: boolean) =>
      ipcRenderer.invoke('terminals:set-flagged', sessionId, flagged),
    stop: (sessionId: string) => ipcRenderer.invoke('terminals:stop', sessionId),
    archive: (sessionId: string) => ipcRenderer.invoke('terminals:archive', sessionId),
    restore: (sessionId: string) => ipcRenderer.invoke('terminals:restore', sessionId),
    delete: (sessionId: string) => ipcRenderer.invoke('terminals:delete', sessionId),
    onData: (listener: (event: TerminalDataEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: TerminalDataEvent): void =>
        listener(payload)
      ipcRenderer.on('terminal:data', handler)
      return () => ipcRenderer.removeListener('terminal:data', handler)
    },
    onState: (listener: (event: TerminalStateEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: TerminalStateEvent): void =>
        listener(payload)
      ipcRenderer.on('terminal:state', handler)
      return () => ipcRenderer.removeListener('terminal:state', handler)
    },
    onMetadata: (listener: (event: TerminalMetadataEvent) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        payload: TerminalMetadataEvent
      ): void => listener(payload)
      ipcRenderer.on('terminal:metadata', handler)
      return () => ipcRenderer.removeListener('terminal:metadata', handler)
    },
    onTransport: (listener: (event: TerminalTransportEvent) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        payload: TerminalTransportEvent
      ): void => listener(payload)
      ipcRenderer.on('terminal:transport', handler)
      return () => ipcRenderer.removeListener('terminal:transport', handler)
    }
  },
  actions: {
    sync: (projectId: string) => ipcRenderer.invoke('actions:sync', projectId),
    create: (input: CreateProjectActionInput) =>
      ipcRenderer.invoke('actions:create', input),
    update: (input: UpdateProjectActionInput) =>
      ipcRenderer.invoke('actions:update', input),
    run: (actionId: string) => ipcRenderer.invoke('actions:run', actionId),
    stop: (actionId: string) => ipcRenderer.invoke('actions:stop', actionId),
    delete: (actionId: string) => ipcRenderer.invoke('actions:delete', actionId)
  },
  temporaryChats: {
    start: (projectId: string) =>
      ipcRenderer.invoke('temporary-chats:start', projectId),
    clear: (sessionId: string) =>
      ipcRenderer.invoke('temporary-chats:clear', sessionId),
    sendPrompt: (sessionId: string, prompt: string) =>
      ipcRenderer.invoke('temporary-chats:send-prompt', sessionId, prompt)
  },
  notes: {
    list: (projectId: string) => ipcRenderer.invoke('notes:list', projectId),
    create: (projectId: string, name: string) =>
      ipcRenderer.invoke('notes:create', projectId, name),
    read: (projectId: string, path: string) =>
      ipcRenderer.invoke('notes:read', projectId, path),
    write: (projectId: string, path: string, content: string) =>
      ipcRenderer.invoke('notes:write', projectId, path, content),
    rename: (projectId: string, path: string, name: string) =>
      ipcRenderer.invoke('notes:rename', projectId, path, name),
    delete: (projectId: string, path: string) =>
      ipcRenderer.invoke('notes:delete', projectId, path)
  },
  files: {
    importFiles: async (projectId: string, parentPath: string, files: File[]) => {
      const paths = files.map((file) => webUtils.getPathForFile(file))
      if (paths.some((path) => !path)) throw new Error('Save the file to your computer before dropping it here.')
      return ipcRenderer.invoke('files:import', projectId, parentPath, paths)
    },
    list: (projectId: string, relativePath = '.') =>
      ipcRenderer.invoke('files:list', projectId, relativePath),
    search: (projectId: string, query: string) =>
      ipcRenderer.invoke('files:search', projectId, query),
    createFile: (projectId: string, parentPath: string, name: string) =>
      ipcRenderer.invoke('files:create-file', projectId, parentPath, name),
    createDirectory: (projectId: string, parentPath: string, name: string) =>
      ipcRenderer.invoke('files:create-directory', projectId, parentPath, name),
    rename: (projectId: string, relativePath: string, name: string) =>
      ipcRenderer.invoke('files:rename', projectId, relativePath, name),
    preview: (projectId: string, relativePath: string) =>
      ipcRenderer.invoke('files:preview', projectId, relativePath),
    getPdfSnapshot: (projectId, relativePath, refresh = false) =>
      ipcRenderer.invoke('files:get-pdf-snapshot', projectId, relativePath, refresh),
    acceptPdfSnapshot: (snapshotId) => ipcRenderer.invoke('files:accept-pdf-snapshot', snapshotId),
    releasePdfSnapshot: (snapshotId) => ipcRenderer.invoke('files:release-pdf-snapshot', snapshotId),
    printPdfSnapshot: (snapshotId) => ipcRenderer.invoke('files:print-pdf-snapshot', snapshotId),
    openInteractiveHtml: (input) => ipcRenderer.invoke('files:interactive-html:open', input),
    closeInteractiveHtml: (id) => ipcRenderer.invoke('files:interactive-html:close', id),
    open: (projectId: string, relativePath: string) =>
      ipcRenderer.invoke('files:open', projectId, relativePath),
    save: (projectId: string, relativePath: string, content: string) =>
      ipcRenderer.invoke('files:save', projectId, relativePath, content),
    download: (projectId: string, relativePath: string) =>
      ipcRenderer.invoke('files:download', projectId, relativePath),
    showInFolder: (projectId: string, relativePath: string) =>
      ipcRenderer.invoke('files:show-in-folder', projectId, relativePath)
  },
  googleDrive: {
    status: (projectId: string) =>
      ipcRenderer.invoke('google-drive:status', projectId),
    listRemotes: () => ipcRenderer.invoke('google-drive:list-remotes'),
    connect: (input: ConnectGoogleDriveInput) =>
      ipcRenderer.invoke('google-drive:connect', input),
    disconnect: (projectId: string) =>
      ipcRenderer.invoke('google-drive:disconnect', projectId),
    openFolder: (projectId: string) =>
      ipcRenderer.invoke('google-drive:open-folder', projectId),
    uploadFile: (projectId: string, relativePath: string) =>
      ipcRenderer.invoke('google-drive:upload-file', projectId, relativePath),
    createPublicLink: (projectId: string, relativePath: string) =>
      ipcRenderer.invoke(
        'google-drive:create-public-link',
        projectId,
        relativePath
      ),
    removePublicLink: (projectId: string, relativePath: string) =>
      ipcRenderer.invoke(
        'google-drive:remove-public-link',
        projectId,
        relativePath
      )
  },
  remoteFolders: {
    list: (connectionId: string, path?: string) =>
      ipcRenderer.invoke('remote-folders:list', connectionId, path)
  },
  conversations: {
    list: (projectId: string, query = '', hiddenCount = 0) =>
      ipcRenderer.invoke('conversations:list', projectId, query, hiddenCount),
    get: (projectId: string, conversationId: string, query = '') =>
      ipcRenderer.invoke('conversations:get', projectId, conversationId, query)
  },
  latex: {
    referenceIndex: (projectId) => ipcRenderer.invoke('latex:reference-index', projectId),
    forwardSync: (projectId, snapshotId, source) => ipcRenderer.invoke('latex:forward-sync', projectId, snapshotId, source),
    readSource: (projectId, path, knownRevision) => ipcRenderer.invoke('latex:read-source', projectId, path, knownRevision),
    saveSource: (projectId, path, content, expectedContent) => ipcRenderer.invoke('latex:save-source', projectId, path, content, expectedContent),
    getWorkspace: (projectId: string) =>
      ipcRenderer.invoke('latex:get-workspace', projectId),
    sourceRevision: (projectId: string) =>
      ipcRenderer.invoke('latex:source-revision', projectId),
    getPdf: (projectId: string) => ipcRenderer.invoke('latex:get-pdf', projectId),
    compile: (projectId: string) => ipcRenderer.invoke('latex:compile', projectId),
    getPdfSnapshot: (projectId: string, expectedPath: string) =>
      ipcRenderer.invoke('latex:get-pdf-snapshot', projectId, expectedPath),
    compilePdfSnapshot: (projectId: string) =>
      ipcRenderer.invoke('latex:compile-pdf-snapshot', projectId),
    acceptPdfSnapshot: (snapshotId: string) =>
      ipcRenderer.invoke('latex:accept-pdf-snapshot', snapshotId),
    readPdfSnapshot: (snapshotId: string) =>
      ipcRenderer.invoke('latex:read-pdf-snapshot', snapshotId),
    releasePdfSnapshot: (snapshotId: string) =>
      ipcRenderer.invoke('latex:release-pdf-snapshot', snapshotId),
    printPdf: (input: PrintLatexPdfInput) =>
      ipcRenderer.invoke('latex:print-pdf', input),
    update: (input: UpdateLatexProjectInput) => ipcRenderer.invoke('latex:update', input),
    startChat: (input: StartLatexChatInput) =>
      ipcRenderer.invoke('latex:start-chat', input),
    setChatMode: (sessionId: string, mode: LatexChatMode) =>
      ipcRenderer.invoke('latex:set-chat-mode', sessionId, mode),
    sendPrompt: (sessionId: string, prompt: string) =>
      ipcRenderer.invoke('latex:send-prompt', sessionId, prompt),
    sendInlineEdit: (input: SendLatexInlineEditInput) =>
      ipcRenderer.invoke('latex:send-inline-edit', input),
    listInlineEdits: (projectId: string) =>
      ipcRenderer.invoke('latex:list-inline-edits', projectId),
    rollbackInlineEdit: (editId: string) =>
      ipcRenderer.invoke('latex:rollback-inline-edit', editId),
    deleteInlineEdit: (editId: string) =>
      ipcRenderer.invoke('latex:delete-inline-edit', editId),
    listComments: (projectId: string) =>
      ipcRenderer.invoke('latex:list-comments', projectId),
    createComment: (input: CreateLatexCommentInput) =>
      ipcRenderer.invoke('latex:create-comment', input),
    deleteComment: (projectId: string, commentId: string) =>
      ipcRenderer.invoke('latex:delete-comment', projectId, commentId),
    changes: (sessionId: string) => ipcRenderer.invoke('latex:changes', sessionId),
    clearChanges: (sessionId: string) =>
      ipcRenderer.invoke('latex:clear-changes', sessionId)
  },
  portForwards: {
    list: (connectionId: string) => ipcRenderer.invoke('port-forwards:list', connectionId),
    create: (input: CreatePortForwardInput) =>
      ipcRenderer.invoke('port-forwards:create', input),
    start: (portForwardId: string) =>
      ipcRenderer.invoke('port-forwards:start', portForwardId),
    stop: (portForwardId: string) =>
      ipcRenderer.invoke('port-forwards:stop', portForwardId),
    delete: (portForwardId: string) =>
      ipcRenderer.invoke('port-forwards:delete', portForwardId),
    onChanged: (listener: () => void) => {
      const handler = (): void => listener()
      ipcRenderer.on('port-forward:changed', handler)
      return () => ipcRenderer.removeListener('port-forward:changed', handler)
    }
  },
  workspaceHistory: {
    setSwitcherOpen: (open: boolean) =>
      ipcRenderer.send('workspace-history:set-switcher-open', open)
  },
  system: {
    copyText: (text: string) => ipcRenderer.invoke('system:copy-text', text),
    readText: () => ipcRenderer.invoke('system:read-text'),
    openProjectFolder: (projectId: string) =>
      ipcRenderer.invoke('system:open-project-folder', projectId),
    openExternal: (url: string) => ipcRenderer.invoke('system:open-external', url),
    setZoomFactor: (factor: number) => {
      const safeFactor = Number.isFinite(factor)
        ? Math.min(1.25, Math.max(0.9, factor))
        : 1
      webFrame.setZoomFactor(safeFactor)
    }
  }
}

if (process.isMainFrame) contextBridge.exposeInMainWorld('projectConsole', api)
