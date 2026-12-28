import { basename, join } from 'node:path'
import { readFile } from 'node:fs/promises'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain as electronIpcMain,
  powerMonitor,
  protocol,
  shell
} from 'electron'
import type {
  ConnectGoogleDriveInput,
  CreateLatexCommentInput,
  CreatePortForwardInput,
  CreateProjectInput,
  CreateProjectActionInput,
  LatexChatMode,
  LatexPdfDocument,
  PrintLatexPdfInput,
  ProjectFolderSelectionPurpose,
  SendLatexInlineEditInput,
  StartLatexChatInput,
  StartTerminalInput,
  UpdateLatexProjectInput,
  UpdateProjectActionInput
} from '../shared/types'
import type { AsyncConversationIndexer } from './conversation-indexer-client'
import { createConversationIndexer } from './conversation-indexer-service'
import { CodexSubagentReader } from './codex-subagents'
import {
  createLocalDirectory,
  createLocalFile,
  downloadLocalFileAsync,
  listLocalFilesAsync,
  openLocalPathAsync,
  previewLocalFileAsync,
  resolveLocalFilePath,
  renameLocalEntry,
  searchLocalFiles,
  writeLocalFile
} from './file-service'
import { GoogleDriveService } from './google-drive-service'
import { GitService } from './git'
import { LatexProjectService, latexPdfPath } from './latex-project-service'
import { normalizeOptionalWebUrl } from './latex-paths'
import { printLatexPdf } from './pdf-printer'
import { PdfSnapshotStore } from './pdf-snapshot-store'
import { readProjectPdf, validatePdfPath } from './pdf-file-service'
import { PortForwardManager, testSshConnection } from './port-forward-manager'
import { ProjectMetadataService } from './project-metadata-service'
import { projectTypeServices } from './project-type-services'
import { RemoteConversationIndexer } from './remote-conversation-indexer'
import {
  createRemoteDirectory,
  createRemoteFile,
  downloadRemoteFile,
  listRemoteFilesAsync,
  listRemoteFoldersAsync,
  openRemotePath,
  previewRemoteFileAsync,
  renameRemoteEntry,
  searchRemoteFiles,
  writeRemoteFileAsync
} from './remote-file-service'
import { discoverSshAliases } from './ssh-config'
import { Store } from './store'
import { readMarkdownViewerFile } from './markdown-viewer'
import { TerminalManager } from './terminal-manager'
import { TerminalDropService } from './terminal-drop-service'
import { AppUpdateService } from './app-update-service'
import { PowerSavingService } from './power-saving-service'
import { HTML_PREVIEW_SCHEME, HTML_PREVIEW_PRIVILEGES, InteractiveHtmlPreviewService, guardInteractiveHtmlNavigation, isInteractiveHtmlUrl } from './html-interactive-preview'
import { appDocument, isAppDocumentUrl, isTrustedIpcSender } from './window-security'
import { RemoteBrowserWindows } from './remote-browser-window'
import { REMOTE_BROWSER_CHANNELS, type RemoteBrowserOpenInput } from '../shared/remoteBrowser'
import type { OpenInteractiveHtmlInput } from '../shared/types'

protocol.registerSchemesAsPrivileged([{ scheme: HTML_PREVIEW_SCHEME, privileges: HTML_PREVIEW_PRIVILEGES }])

let mainWindow: BrowserWindow | null = null
let remoteBrowsers: RemoteBrowserWindows
let rendererOwnerSequence = 0
const rendererOwners = new WeakMap<Electron.WebContents, number>()
let store: Store
let terminals: TerminalManager
let powerSaving: PowerSavingService
let terminalDrops: TerminalDropService
let conversations: AsyncConversationIndexer
let remoteConversations: RemoteConversationIndexer
const codexSubagents = new CodexSubagentReader()
const pdfSnapshots = new PdfSnapshotStore()
const interactiveHtml = new InteractiveHtmlPreviewService(async (projectId, path) => {
  const project = store.getProjectForRuntime(projectId)
  if (!project || project.archived) throw new Error('Project not found.')
  const connection = store.getConnection(project.connectionId)
  if (!connection) throw new Error('Project connection not found.')
  return connection.kind === 'local' ? previewLocalFileAsync(project.folder, path)
    : previewRemoteFileAsync(connection.sshAlias ?? connection.name, project.folder, path)
})
let portForwards: PortForwardManager
let latex: LatexProjectService
let metadata: ProjectMetadataService
let googleDrive: GoogleDriveService
let gitService: GitService
const appUpdates = new AppUpdateService({
  platform: process.platform, packaged: app.isPackaged, currentVersion: app.getVersion(),
  readConfig: async () => JSON.parse(await readFile(join(process.resourcesPath, 'panepilot-updates.json'), 'utf8')),
  loadBridge: async () => (await import('electron-sparkle-updater')).loadSparkleBridgeForApp(),
  notify: (state) => { if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('updates:changed', state) },
  restartBlocker: () => terminalDrops?.hasActiveTransfers() || remoteBrowsers?.hasActiveTransfers()
    ? 'Wait for file transfers to finish before updating.' : terminals?.updateRestartBlocker() ?? null
})

// Keep the existing application-data identity when the packaged product name is PanePilot.
app.setName('PanePilot')
app.setPath('userData', join(app.getPath('appData'), 'project-console'))
const appIconPath = app.isPackaged
  ? join(process.resourcesPath, 'icon.png')
  : join(__dirname, '../../build/icon.png')
const ownsSingleInstanceLock = app.requestSingleInstanceLock()
const rendererFile = join(__dirname, '../renderer/index.html')
const rendererDevServerUrl = !app.isPackaged && process.env.ELECTRON_RENDERER_URL ? process.env.ELECTRON_RENDERER_URL : null
const rendererDocument = appDocument(rendererFile, rendererDevServerUrl)
remoteBrowsers = new RemoteBrowserWindows({ document: rendererDocument, rendererFile,
  devUrl: rendererDevServerUrl, preload: join(__dirname, '../preload/remote-browser.cjs'), icon: appIconPath })

// Every application channel is registered through this wrapper, so a handler
// cannot forget the check. General app APIs require the main window's own
// document. Separate remote browsers get only their explicit, read/download
// channel allowlist and may never use the main window's mutation bridge.
const ipcMain = {
  handle(
    channel: string,
    listener: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown
  ): void {
    electronIpcMain.handle(channel, (event, ...args) => {
      const browserChannel = (REMOTE_BROWSER_CHANNELS as readonly string[]).includes(channel)
      const trusted = browserChannel ? remoteBrowsers.trusts(event)
        : isTrustedIpcSender(rendererDocument, mainWindow?.webContents, event)
      if (!trusted) {
        throw new Error('PanePilot ignored a request that did not come from its own window.')
      }
      return listener(event, ...args)
    })
  },
  on(
    channel: string,
    listener: (event: Electron.IpcMainEvent, ...args: any[]) => void
  ): void {
    electronIpcMain.on(channel, (event, ...args) => {
      if (isTrustedIpcSender(rendererDocument, mainWindow?.webContents, event)) listener(event, ...args)
    })
  }
}

async function openExternalWebUrl(rawUrl: string): Promise<void> {
  const url = normalizeOptionalWebUrl(rawUrl, 'External URL')
  if (!url) throw new Error('External URL is required.')
  await shell.openExternal(url)
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 980,
    minHeight: 650,
    title: 'PanePilot',
    icon: appIconPath,
    backgroundColor: '#090b10',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 17, y: 17 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegrationInSubFrames: false,
      nodeIntegration: false
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
  mainWindow.on('blur', () => {
    mainWindow?.webContents.setIgnoreMenuShortcuts(false)
  })
  mainWindow.webContents.on('did-start-loading', () => {
    mainWindow?.webContents.setIgnoreMenuShortcuts(false)
  })
  const windowContents = mainWindow.webContents
  const staysInApp = (url: string): boolean => isAppDocumentUrl(rendererDocument, url)
  let rendererOwnerId = ++rendererOwnerSequence
  rendererOwners.set(windowContents, rendererOwnerId)
  const discardRendererResources = (renewOwner: boolean): void => {
    if (!mainWindow || mainWindow.webContents === windowContents) terminals.clearOutputConsumers()
    const previousOwnerId = rendererOwnerId
    if (renewOwner) rendererOwners.set(windowContents, (rendererOwnerId = ++rendererOwnerSequence))
    else rendererOwners.delete(windowContents)
    void pdfSnapshots.disposeOwner(previousOwnerId).catch((error) => {
      console.warn('Could not remove closed-window PDF snapshots.', error)
    })
  }
  mainWindow.webContents.on('did-start-navigation', (details) => {
    // This fires before will-navigate, also for a navigation the lock below
    // then cancels. Only a navigation that proceeds replaces the document.
    if (details.isMainFrame && !details.isSameDocument && staysInApp(details.url)) discardRendererResources(true)
  })
  mainWindow.webContents.on('render-process-gone', () => {
    discardRendererResources(true)
  })
  mainWindow.webContents.once('destroyed', () => {
    discardRendererResources(false)
  })
  // The window only ever shows PanePilot's own document. A link, form, image
  // map, script, or dropped file must not replace it with a page that would
  // then inherit the preload bridge. Programmatic loads and reloads are not
  // affected; links meant for a browser go through openExternalWebUrl.
  const keepAppDocument = (event: Electron.Event, url: string, mainFrame: boolean): void => {
    if (mainFrame && !staysInApp(url)) event.preventDefault()
  }
  mainWindow.webContents.on('will-navigate', (event) => keepAppDocument(event, event.url, true))
  mainWindow.webContents.on('will-redirect', (event) => keepAppDocument(event, event.url, event.isMainFrame))
  guardInteractiveHtmlNavigation(mainWindow.webContents, interactiveHtml, staysInApp)
  mainWindow.webContents.setWindowOpenHandler(({ url, referrer }) => {
    if (isInteractiveHtmlUrl(referrer.url) || isInteractiveHtmlUrl(url)) return { action: 'deny' }
    void openExternalWebUrl(url).catch((error) => {
      console.error('Could not open external URL.', error)
    })
    return { action: 'deny' }
  })

  if (rendererDevServerUrl) {
    void mainWindow.loadURL(rendererDevServerUrl)
  } else {
    void mainWindow.loadFile(rendererFile)
  }
}

function registerIpc(): void {
  ipcMain.handle('remote-browser:open', (_event, input: RemoteBrowserOpenInput) => {
    if (!input || typeof input !== 'object' || Boolean(input.projectId) === Boolean(input.connectionId)) {
      throw new Error('Choose a remote project or SSH connection.')
    }
    const project = typeof input.projectId === 'string' ? store.getProjectForRuntime(input.projectId) : null
    if (input.projectId && (!project || project.archived)) throw new Error('Project not found.')
    const connectionId = project?.connectionId ?? input.connectionId
    const connection = typeof connectionId === 'string' ? store.getConnection(connectionId) : null
    if (!connection || connection.kind !== 'ssh') throw new Error('Choose an SSH connection.')
    return remoteBrowsers.open(connection, project)
  })
  ipcMain.handle('remote-browser:context', event => remoteBrowsers.context(event))
  ipcMain.handle('remote-browser:unlock-sudo', (event, path, password) => remoteBrowsers.unlockSudo(event, path, password))
  ipcMain.handle('remote-browser:lock-sudo', event => remoteBrowsers.lockSudo(event))
  ipcMain.handle('remote-browser:list', (event, path, hidden) => remoteBrowsers.list(event, path, hidden))
  ipcMain.handle('remote-browser:preview', (event, path) => remoteBrowsers.preview(event, path))
  ipcMain.handle('remote-browser:change-file', (event, request) => remoteBrowsers.changeFile(event, request))
  ipcMain.handle('remote-browser:pdf', (event, path, refresh = false) => remoteBrowsers.pdf(event, path, refresh))
  ipcMain.handle('remote-browser:accept-pdf', (event, id) => remoteBrowsers.acceptPdf(event, id))
  ipcMain.handle('remote-browser:release-pdf', (event, id) => remoteBrowsers.releasePdf(event, id))
  ipcMain.handle('remote-browser:print-pdf', (event, id) => appUpdates.protectRestartWhile(() => remoteBrowsers.printPdf(event, id)))
  ipcMain.handle('remote-browser:download', (event, path) => remoteBrowsers.download(event, path))
  ipcMain.handle('remote-browser:upload', (event, directory, paths) => remoteBrowsers.upload(event, directory, paths))
  ipcMain.handle('remote-browser:cancel-transfer', (event, id) => remoteBrowsers.cancelTransfer(event, id))
  ipcMain.handle('remote-browser:transfers', event => remoteBrowsers.transferHistory(event))
  ipcMain.handle('remote-browser:reveal-download', (event, id) => remoteBrowsers.revealDownload(event, id))
  ipcMain.handle('remote-browser:external', (event, url) => remoteBrowsers.external(event, url))
  const powerSavingSender = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid power saving sender.')
  }
  ipcMain.handle('power-saving:get', (event) => { powerSavingSender(event); return powerSaving.get() })
  ipcMain.handle('power-saving:save', (event, settings: unknown) => { powerSavingSender(event); return powerSaving.save(settings) })
  ipcMain.handle('power-saving:memory', async (event) => {
    powerSavingSender(event)
    // Electron reports each process working set in KiB. This is an estimate,
    // not a measurement of unique system-wide RAM. External process trees are
    // sampled separately, with Electron PIDs excluded from agent attribution.
    const processes = app.getAppMetrics().map(metric => ({ pid: metric.pid,
      name: metric.type === 'Browser' ? 'Main' : metric.type === 'Tab' ? 'Renderer' : metric.type,
      bytes: Math.max(0, metric.memory.workingSetSize) * 1024 }))
    const external = await terminals.localProcessMemory(processes.map(item => item.pid))
    return { totalBytes: processes.reduce((sum, item) => sum + item.bytes, 0), processes, ...external, sampledAt: new Date().toISOString() }
  })
  ipcMain.on('terminals:set-visible', (event, sessionId: unknown, viewId: unknown, visible: unknown) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame ||
        typeof sessionId !== 'string' || sessionId.length > 100 || typeof viewId !== 'string' || viewId.length > 100 || typeof visible !== 'boolean') return
    terminals.setVisible(sessionId, viewId, visible)
  })
  const markdownSender = (event: Electron.IpcMainInvokeEvent) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid Markdown viewer sender.')
  }
  ipcMain.handle('markdown-viewer:list', (event) => { markdownSender(event); return store.listMarkdownPreviews() })
  ipcMain.handle('markdown-viewer:get', (event, id: string) => { markdownSender(event); return store.getMarkdownPreview(id) })
  ipcMain.handle('markdown-viewer:clipboard', (event) => {
    markdownSender(event)
    return store.addMarkdownPreview(clipboard.readText(), 'clipboard')
  })
  ipcMain.handle('markdown-viewer:open-file', async (event) => {
    markdownSender(event)
    const selection = await dialog.showOpenDialog(mainWindow!, { title: 'Open Markdown', properties: ['openFile'],
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdown'] }] })
    if (selection.canceled || !selection.filePaths[0]) return null
    const selected = await readMarkdownViewerFile(selection.filePaths[0])
    return store.addMarkdownPreview(selected.content, 'file', selected.path)
  })
  ipcMain.handle('markdown-viewer:remove', (event, id: string) => { markdownSender(event); store.removeMarkdownPreview(id) })
  const updateSender = (event: Electron.IpcMainInvokeEvent) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid update sender.')
  }
  ipcMain.handle('updates:get', (event) => { updateSender(event); return appUpdates.get() })
  ipcMain.handle('updates:check', (event) => { updateSender(event); return appUpdates.check() })
  ipcMain.handle('updates:restart', (event) => { updateSender(event); return appUpdates.restart() })
  ipcMain.handle('files:interactive-html:open', (event, input: OpenInteractiveHtmlInput) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid HTML preview sender.')
    return interactiveHtml.open(event.sender.id, input)
  })
  ipcMain.handle('files:interactive-html:close', (event, id: string) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame || typeof id !== 'string') throw new Error('Invalid HTML preview sender.')
    interactiveHtml.close(event.sender.id, id)
  })
  ipcMain.handle('quick-notes:get', (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid quick notes sender.')
    return store.getQuickNotes()
  })
  ipcMain.handle('quick-notes:save', (event, document: unknown) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid quick notes sender.')
    return store.saveQuickNotes(document)
  })
  ipcMain.handle('files:import', (event, projectId: string, parentPath: string, paths: string[]) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid file import sender.')
    return terminalDrops.copyToProject(projectId, parentPath, paths)
  })
  ipcMain.handle('terminal-drops:drop', (event, sessionId: string, paths: string[]) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid upload sender.')
    return terminalDrops.drop(sessionId, paths)
  })
  ipcMain.handle('terminal-drops:list', (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error('Invalid upload sender.')
    return terminalDrops.list()
  })
  ipcMain.on(
    'workspace-history:set-switcher-open',
    (event, open: unknown) => {
      if (event.sender !== mainWindow?.webContents) return
      event.sender.setIgnoreMenuShortcuts(open === true)
    }
  )
  ipcMain.handle('connections:list', () => store.listConnections())
  ipcMain.handle('connections:refresh', () => {
    store.syncConnections(discoverSshAliases())
    return store.listConnections()
  })
  ipcMain.handle('connections:test', (_event, connectionId: string) => {
    const connection = store.getConnection(connectionId)
    if (!connection || connection.kind !== 'ssh' || !connection.sshAlias) {
      throw new Error('Choose a valid SSH connection.')
    }
    return testSshConnection(connection.sshAlias)
  })
  ipcMain.handle('projects:list', () => store.listProjectsForRenderer())
  ipcMain.handle('projects:get', (_event, projectId: string) =>
    store.getProjectForRenderer(projectId)
  )
  ipcMain.handle('projects:choose-folder', async (_event, rawPurpose?: unknown) => {
    const purpose: ProjectFolderSelectionPurpose =
      rawPurpose === 'parent' ? 'parent' : 'project'
    const result = await dialog.showOpenDialog(mainWindow!, {
      title:
        purpose === 'parent'
          ? 'Choose where to create the new project folder'
          : 'Choose a project folder',
      buttonLabel: purpose === 'parent' ? 'Choose Location' : 'Choose Project',
      properties: ['openDirectory', 'createDirectory']
    })
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle('projects:create', async (_event, input: CreateProjectInput) => {
    const connection = store.getConnection(input.connectionId)
    if (!connection) throw new Error('Choose a valid connection.')
    const service = projectTypeServices.get(input.type)
    if (!service) throw new Error('Choose a supported project type.')
    return service.create(store, input, connection)
  })
  ipcMain.handle('projects:rename', (_event, projectId: string, name: string) => {
    store.renameProject(projectId, name)
  })
  ipcMain.handle(
    'projects:set-icon',
    (_event, projectId: string, icon: string | null) => {
      store.setProjectIcon(projectId, icon)
    }
  )
  ipcMain.handle(
    'projects:link',
    (_event, projectId: string, linkedProjectId: string) => {
      store.linkProject(projectId, linkedProjectId)
    }
  )
  ipcMain.handle(
    'projects:unlink',
    (_event, projectId: string, linkedProjectId: string) => {
      store.unlinkProject(projectId, linkedProjectId)
    }
  )
  ipcMain.handle('projects:archive', (_event, projectId: string) =>
    terminals.archiveProject(projectId)
  )
  ipcMain.handle('projects:restore', (_event, projectId: string) => {
    store.archiveProject(projectId, false)
  })
  ipcMain.handle('projects:delete', (_event, projectId: string) => {
    store.deleteProject(projectId)
  })
  ipcMain.handle(
    'projects:update-repository',
    (_event, projectId: string, rawUrl: string | null) => {
      store.updateProjectRepository(
        projectId,
        normalizeOptionalWebUrl(rawUrl ?? undefined, 'Repository URL')
      )
    }
  )
  ipcMain.handle('projects:open-repository', async (_event, url: string) => {
    if (!/^https?:\/\//i.test(url)) throw new Error('Only web repository URLs can be opened.')
    await shell.openExternal(url)
  })
  ipcMain.handle('git:status', (_event, projectId: string) =>
    gitService.status(projectId)
  )
  ipcMain.handle('git:repository-visibility', (_event, projectId: string) =>
    gitService.repositoryVisibility(projectId)
  )
  ipcMain.handle(
    'git:commits',
    (_event, projectId: string, offset?: number, limit?: number, tipHash?: string) =>
      gitService.commits(projectId, offset, limit, tipHash)
  )
  ipcMain.handle('git:branches', (_event, projectId: string) =>
    gitService.branches(projectId)
  )

  ipcMain.handle('terminals:start', (_event, input: StartTerminalInput) => terminals.start(input))
  ipcMain.handle('terminals:preview', (event, sessionId: string) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame || typeof sessionId !== 'string') {
      throw new Error('Invalid terminal preview request.')
    }
    return terminals.preview(sessionId)
  })
  const readSubagents = async (event: Electron.IpcMainInvokeEvent, sessionId: string, summaryOnly: boolean) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Invalid sub-agent viewer sender.')
    }
    if (typeof sessionId !== 'string') throw new Error('Choose a Codex terminal.')
    const session = store.getSession(sessionId)
    if (!session || session.archived || session.profile !== 'codex' ||
      (session.kind !== 'terminal' && (session.kind !== 'latex-chat' || session.latexChat?.purpose !== 'writing'))) {
      throw new Error('Choose an active Codex terminal or writing chat.')
    }
    const project = store.getProjectForRuntime(session.projectId)
    if (!project || project.archived) throw new Error('Project not found.')
    const connection = store.getConnection(project.connectionId)
    if (!connection) throw new Error('Project connection not found.')
    if (!session.providerSessionId) throw new Error('This terminal has no linked Codex thread yet. Wait for it to connect, then try again.')
    return codexSubagents[summaryOnly ? 'summary' : 'read'](session.providerSessionId, project.folder,
      connection.kind === 'ssh' ? connection.sshAlias ?? connection.name : undefined)
  }
  ipcMain.handle('terminals:subagents', (event, sessionId: string) => readSubagents(event, sessionId, false))
  ipcMain.handle('terminals:subagent-summary', (event, sessionId: string) => readSubagents(event, sessionId, true))
  ipcMain.handle('actions:sync', (_event, projectId: string) =>
    appUpdates.protectRestartWhile(() => terminals.syncActions(projectId))
  )
  ipcMain.handle('actions:create', (_event, input: CreateProjectActionInput) =>
    appUpdates.protectRestartWhile(() => terminals.createAction(input))
  )
  ipcMain.handle('actions:update', (_event, input: UpdateProjectActionInput) =>
    appUpdates.protectRestartWhile(() => terminals.updateAction(input))
  )
  ipcMain.handle('actions:run', (_event, actionId: string) =>
    terminals.runAction(actionId)
  )
  ipcMain.handle('actions:stop', (_event, actionId: string) =>
    terminals.stopAction(actionId)
  )
  ipcMain.handle('actions:delete', (_event, actionId: string) =>
    appUpdates.protectRestartWhile(() => terminals.deleteAction(actionId))
  )
  ipcMain.handle('temporary-chats:start', (_event, projectId: string) =>
    terminals.startTemporaryCodexChat(projectId)
  )
  ipcMain.handle('temporary-chats:clear', (_event, sessionId: string) =>
    terminals.clearTemporaryCodexChat(sessionId)
  )
  ipcMain.handle(
    'temporary-chats:send-prompt',
    (_event, sessionId: string, prompt: string) => {
      terminals.sendTemporaryCodexChatPrompt(sessionId, prompt)
    }
  )
  ipcMain.handle('terminals:discover', (_event, connectionId?: string) =>
    terminals.reconcileSessions(connectionId)
  )
  ipcMain.handle(
    'terminals:attach',
    async (event, sessionId: string, cols: number, rows: number, consumerId?: string) => {
      if (event.sender !== mainWindow?.webContents || event.sender.isDestroyed() || event.senderFrame !== event.sender.mainFrame ||
        typeof sessionId !== 'string' || (consumerId !== undefined && typeof consumerId !== 'string')) {
        throw new Error('Invalid terminal attach request.')
      }
      const ownerId = rendererOwners.get(event.sender)
      const result = await terminals.attach(sessionId, cols, rows, consumerId)
      if (event.sender.isDestroyed() || event.sender !== mainWindow?.webContents ||
        rendererOwners.get(event.sender) !== ownerId) {
        if (consumerId) terminals.unsubscribeOutput(sessionId, consumerId)
        throw new Error('The terminal preview window has closed.')
      }
      return result
    }
  )
  ipcMain.on('terminals:acknowledge-output', (event, sessionId: unknown, consumerId: unknown, generation: unknown, sequence: unknown) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame ||
      typeof sessionId !== 'string' || typeof consumerId !== 'string' || typeof generation !== 'string' ||
      typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 0) return
    terminals.acknowledgeOutput(sessionId, consumerId, generation, sequence)
  })
  ipcMain.on('terminals:unsubscribe-output', (event, sessionId: unknown, consumerId: unknown) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame ||
      typeof sessionId !== 'string' || typeof consumerId !== 'string') return
    terminals.unsubscribeOutput(sessionId, consumerId)
  })
  ipcMain.handle(
    'terminals:retry-attach',
    (_event, sessionId: string, cols: number, rows: number) =>
      terminals.retryAttach(sessionId, cols, rows)
  )
  ipcMain.handle('terminals:capture-buffer', (_event, sessionId: string) =>
    terminals.captureBuffer(sessionId)
  )

  ipcMain.handle('latex:get-workspace', (_event, projectId: string) =>
    latex.getWorkspace(projectId)
  )
  const sourceSender = (event: Electron.IpcMainInvokeEvent) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid LaTeX source sender.')
  }
  ipcMain.handle('latex:read-source', (event, projectId: string, path: string, knownRevision?: string) => {
    sourceSender(event); return latex.readSource(projectId, path, knownRevision)
  })
  ipcMain.handle('latex:reference-index', (event, projectId: string) => {
    sourceSender(event)
    if (typeof projectId !== 'string') throw new Error('Choose a LaTeX project.')
    return latex.referenceIndex(projectId)
  })
  ipcMain.handle('latex:save-source', (event, projectId: string, path: string, content: string, expectedContent: string) => {
    sourceSender(event); return appUpdates.protectRestartWhile(() => latex.saveSource(projectId, path, content, expectedContent))
  })
  ipcMain.handle('latex:source-revision', (_event, projectId: string) =>
    latex.sourceRevision(projectId)
  )
  ipcMain.handle('latex:get-pdf', (_event, projectId: string) =>
    latex.getPdf(projectId)
  )
  ipcMain.handle('latex:compile', (_event, projectId: string) =>
    appUpdates.protectRestartWhile(() => latex.compile(projectId))
  )
  const pdfSnapshotOwner = (event: Electron.IpcMainInvokeEvent): number => {
    if (event.sender !== mainWindow?.webContents || event.sender.isDestroyed() ||
      event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Invalid PDF preview sender.')
    }
    const ownerId = rendererOwners.get(event.sender)
    if (ownerId === undefined) throw new Error('The PDF preview window has closed.')
    return ownerId
  }
  const pdfSnapshotPath = (projectId: string): string => {
    if (typeof projectId !== 'string') throw new Error('Choose a LaTeX project.')
    const project = store.getProjectForRuntime(projectId)
    if (!project || project.archived || !project.latex) throw new Error('LaTeX project not found.')
    return latexPdfPath(project.latex.mainFile)
  }
  const expectedPdfSnapshot = async (path: string, load: () => Promise<LatexPdfDocument>): Promise<LatexPdfDocument> => {
    const document = await load()
    if (document.path !== path) throw new Error('The configured PDF path has changed. Reopen the preview.')
    return document
  }
  ipcMain.handle('latex:get-pdf-snapshot', (event, projectId: string, expectedPath: string) => {
    const ownerId = pdfSnapshotOwner(event)
    const path = pdfSnapshotPath(projectId)
    if (expectedPath !== path) throw new Error('The configured PDF path has changed. Reopen the preview.')
    return pdfSnapshots.acquire(ownerId, `${projectId}\0${path}`, () =>
      expectedPdfSnapshot(path, () => latex.getPdf(projectId))
    )
  })
  ipcMain.handle('latex:compile-pdf-snapshot', (event, projectId: string) => {
    const ownerId = pdfSnapshotOwner(event)
    const path = pdfSnapshotPath(projectId)
    return appUpdates.protectRestartWhile(() =>
      pdfSnapshots.acquire(ownerId, `${projectId}\0${path}`, () =>
        expectedPdfSnapshot(path, () => latex.compile(projectId)), true
      )
    )
  })
  ipcMain.handle('latex:forward-sync', async (event, projectId: string, snapshotId: string, source: import('../shared/latexIntelligence').LatexSourceLocation) => {
    const ownerId = pdfSnapshotOwner(event)
    const path = pdfSnapshotPath(projectId)
    if (typeof snapshotId !== 'string') throw new Error('Choose the open PDF snapshot.')
    const snapshot = await pdfSnapshots.read(ownerId, snapshotId, `${projectId}\0${path}`)
    return latex.forwardSync(projectId, snapshot, source)
  })
  ipcMain.handle('files:get-pdf-snapshot', (event, projectId: string, path: string, refresh = false) => {
    const ownerId = pdfSnapshotOwner(event)
    validatePdfPath(path)
    if (typeof projectId !== 'string' || typeof refresh !== 'boolean') throw new Error('Invalid PDF preview request.')
    const project = store.getProjectForRuntime(projectId)
    if (!project || project.archived) throw new Error('Project not found.')
    const connection = store.getConnection(project.connectionId)
    if (!connection) throw new Error('Project connection not found.')
    // Files reload must never silently replace the separate LaTeX compiled snapshot.
    const key = JSON.stringify(['files', projectId, connection.id, project.folder, path])
    return pdfSnapshots.acquire(ownerId, key, () => readProjectPdf(project.folder, connection, path), refresh)
  })
  ipcMain.handle('files:accept-pdf-snapshot', (event, snapshotId: string) => {
    const ownerId = pdfSnapshotOwner(event)
    if (typeof snapshotId !== 'string') throw new Error('Choose an open PDF snapshot.')
    return pdfSnapshots.accept(ownerId, snapshotId)
  })
  ipcMain.handle('files:release-pdf-snapshot', (event, snapshotId: string) => {
    const ownerId = pdfSnapshotOwner(event)
    if (typeof snapshotId !== 'string') throw new Error('Choose an open PDF snapshot.')
    return pdfSnapshots.release(ownerId, snapshotId)
  })
  ipcMain.handle('files:print-pdf-snapshot', (event, snapshotId: string) => {
    const ownerId = pdfSnapshotOwner(event)
    if (typeof snapshotId !== 'string') throw new Error('Choose an open PDF snapshot.')
    return appUpdates.protectRestartWhile(async () => {
      const document = await pdfSnapshots.read(ownerId, snapshotId)
      await printLatexPdf(document)
    })
  })
  ipcMain.handle('latex:accept-pdf-snapshot', (event, snapshotId: string) => {
    const ownerId = pdfSnapshotOwner(event)
    if (typeof snapshotId !== 'string') throw new Error('Choose an open PDF snapshot.')
    return pdfSnapshots.accept(ownerId, snapshotId)
  })
  ipcMain.handle('latex:read-pdf-snapshot', (event, snapshotId: string) => {
    const ownerId = pdfSnapshotOwner(event)
    if (typeof snapshotId !== 'string') throw new Error('Choose an open PDF snapshot.')
    return pdfSnapshots.read(ownerId, snapshotId)
  })
  ipcMain.handle('latex:release-pdf-snapshot', (event, snapshotId: string) => {
    const ownerId = pdfSnapshotOwner(event)
    if (typeof snapshotId !== 'string') throw new Error('Choose an open PDF snapshot.')
    return pdfSnapshots.release(ownerId, snapshotId)
  })
  ipcMain.handle('latex:print-pdf', (_event, input: PrintLatexPdfInput) =>
    printLatexPdf(input)
  )
  ipcMain.handle('latex:update', (_event, input: UpdateLatexProjectInput) =>
    latex.update(input)
  )
  ipcMain.handle('latex:start-chat', (_event, input: StartLatexChatInput) =>
    latex.startChat(input)
  )
  ipcMain.handle(
    'latex:set-chat-mode',
    (_event, sessionId: string, mode: LatexChatMode) => {
      latex.setChatMode(sessionId, mode)
    }
  )
  ipcMain.handle('latex:send-prompt', (_event, sessionId: string, prompt: string) => {
    return latex.sendPrompt(sessionId, prompt)
  })
  ipcMain.handle(
    'latex:send-inline-edit',
    (_event, input: SendLatexInlineEditInput) => {
      return appUpdates.protectRestartWhile(() => latex.sendInlineEdit(input))
    }
  )
  ipcMain.handle('latex:list-inline-edits', (_event, projectId: string) =>
    latex.listInlineEdits(projectId)
  )
  ipcMain.handle('latex:rollback-inline-edit', (_event, editId: string) =>
    appUpdates.protectRestartWhile(() => latex.rollbackInlineEdit(editId))
  )
  ipcMain.handle('latex:delete-inline-edit', (_event, editId: string) => {
    latex.deleteInlineEdit(editId)
  })
  ipcMain.handle('latex:list-comments', (_event, projectId: string) =>
    latex.listComments(projectId)
  )
  ipcMain.handle(
    'latex:create-comment',
    (_event, input: CreateLatexCommentInput) => appUpdates.protectRestartWhile(() => latex.createComment(input))
  )
  ipcMain.handle(
    'latex:delete-comment',
    (_event, projectId: string, commentId: string) =>
      appUpdates.protectRestartWhile(() => latex.deleteComment(projectId, commentId))
  )
  ipcMain.handle('latex:changes', (_event, sessionId: string) =>
    latex.changes(sessionId)
  )
  ipcMain.handle('latex:clear-changes', (_event, sessionId: string) => {
    latex.clearChanges(sessionId)
  })
  ipcMain.handle('terminals:write', (_event, sessionId: string, data: string) => {
    terminals.write(sessionId, data)
  })
  ipcMain.handle(
    'terminals:resize',
    (_event, sessionId: string, cols: number, rows: number) => {
      terminals.resize(sessionId, cols, rows)
    }
  )
  ipcMain.handle('terminals:acknowledge', (_event, sessionId: string) => {
    terminals.acknowledge(sessionId)
  })
  ipcMain.handle(
    'terminals:resume-agent',
    (_event, sessionId: string) => terminals.resumeAgent(sessionId)
  )
  ipcMain.handle('terminals:force-reload-agent', (_event, sessionId: string) =>
    terminals.forceReloadAgent(sessionId)
  )
  ipcMain.handle('terminals:rename', (_event, sessionId: string, name: string) =>
    terminals.rename(sessionId, name)
  )
  ipcMain.handle(
    'terminals:transfer',
    (_event, sessionId: string, targetProjectId: string) =>
      terminals.transferSession(sessionId, targetProjectId)
  )
  ipcMain.handle('terminals:set-pinned', (_event, sessionId: string, pinned: boolean) => {
    terminals.setPinned(sessionId, pinned)
  })
  ipcMain.handle(
    'terminals:set-flagged',
    (_event, sessionId: string, flagged: boolean) => {
      terminals.setFlagged(sessionId, flagged)
    }
  )
  ipcMain.handle('terminals:stop', (_event, sessionId: string) => terminals.stop(sessionId))
  for (const operation of ['archive', 'restore'] as const) {
    ipcMain.handle(`terminals:${operation}`, (event, sessionId: string) => {
      if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame || typeof sessionId !== 'string') {
        throw new Error('Invalid terminal archive request.')
      }
      return appUpdates.protectRestartWhile(() => terminals[operation](sessionId))
    })
  }
  ipcMain.handle('terminals:delete', (_event, sessionId: string) =>
    terminals.delete(sessionId)
  )

  ipcMain.handle('files:list', async (_event, projectId: string, relativePath = '.') => {
    const project = store.getProjectForRuntime(projectId)
    if (!project) throw new Error('Project not found.')
    const connection = store.getConnection(project.connectionId)
    if (!connection) throw new Error('Project connection not found.')
    return connection.kind === 'local'
      ? listLocalFilesAsync(project.folder, relativePath)
      : listRemoteFilesAsync(connection.sshAlias!, project.folder, relativePath)
  })

  ipcMain.handle('files:search', async (_event, projectId: string, query: string) => {
    const project = store.getProjectForRuntime(projectId)
    if (!project) throw new Error('Project not found.')
    const connection = store.getConnection(project.connectionId)
    if (!connection) throw new Error('Project connection not found.')
    return connection.kind === 'local'
      ? searchLocalFiles(project.folder, query)
      : searchRemoteFiles(connection.sshAlias!, project.folder, query)
  })

  ipcMain.handle(
    'files:create-file',
    async (_event, projectId: string, parentPath: string, name: string) => {
      const project = store.getProjectForRuntime(projectId)
      if (!project) throw new Error('Project not found.')
      const connection = store.getConnection(project.connectionId)
      if (!connection) throw new Error('Project connection not found.')
      return connection.kind === 'local'
        ? createLocalFile(project.folder, parentPath, name)
        : createRemoteFile(
            connection.sshAlias!,
            project.folder,
            parentPath,
            name
          )
    }
  )
  ipcMain.handle(
    'files:create-directory',
    async (_event, projectId: string, parentPath: string, name: string) => {
      const project = store.getProjectForRuntime(projectId)
      if (!project) throw new Error('Project not found.')
      const connection = store.getConnection(project.connectionId)
      if (!connection) throw new Error('Project connection not found.')
      return connection.kind === 'local'
        ? createLocalDirectory(project.folder, parentPath, name)
        : createRemoteDirectory(
            connection.sshAlias!,
            project.folder,
            parentPath,
            name
          )
    }
  )
  ipcMain.handle(
    'files:rename',
    async (_event, projectId: string, relativePath: string, name: string) => {
      const project = store.getProjectForRuntime(projectId)
      if (!project) throw new Error('Project not found.')
      const connection = store.getConnection(project.connectionId)
      if (!connection) throw new Error('Project connection not found.')
      return connection.kind === 'local'
        ? renameLocalEntry(project.folder, relativePath, name)
        : renameRemoteEntry(
            connection.sshAlias!,
            project.folder,
            relativePath,
            name
          )
    }
  )

  ipcMain.handle('notes:list', (_event, projectId: string) =>
    metadata.listNotes(projectId)
  )
  ipcMain.handle('notes:create', (_event, projectId: string, name: string) =>
    appUpdates.protectRestartWhile(() => metadata.createNote(projectId, name))
  )
  ipcMain.handle('notes:read', (_event, projectId: string, path: string) =>
    metadata.readNote(projectId, path)
  )
  ipcMain.handle(
    'notes:write',
    (_event, projectId: string, path: string, content: string) =>
      appUpdates.protectRestartWhile(() => metadata.writeNote(projectId, path, content))
  )
  ipcMain.handle(
    'notes:rename',
    (_event, projectId: string, path: string, name: string) =>
      appUpdates.protectRestartWhile(() => metadata.renameNote(projectId, path, name))
  )
  ipcMain.handle('notes:delete', (_event, projectId: string, path: string) => {
    return appUpdates.protectRestartWhile(() => metadata.deleteNote(projectId, path))
  })
  ipcMain.handle('files:preview', async (_event, projectId: string, relativePath: string) => {
    const project = store.getProjectForRuntime(projectId)
    if (!project) throw new Error('Project not found.')
    const connection = store.getConnection(project.connectionId)
    if (!connection) throw new Error('Project connection not found.')
    return connection.kind === 'local'
      ? previewLocalFileAsync(project.folder, relativePath, true)
      : previewRemoteFileAsync(connection.sshAlias!, project.folder, relativePath, true)
  })
  ipcMain.handle('files:open', async (_event, projectId: string, relativePath: string) => {
    const project = store.getProjectForRuntime(projectId)
    if (!project) throw new Error('Project not found.')
    const connection = store.getConnection(project.connectionId)
    if (!connection) throw new Error('Project connection not found.')
    return connection.kind === 'local'
      ? openLocalPathAsync(project.folder, relativePath)
      : openRemotePath(connection.sshAlias!, project.folder, relativePath)
  })
  ipcMain.handle(
    'files:save',
    async (_event, projectId: string, relativePath: string, content: string) => appUpdates.protectRestartWhile(async () => {
      const project = store.getProjectForRuntime(projectId)
      if (!project) throw new Error('Project not found.')
      const connection = store.getConnection(project.connectionId)
      if (!connection) throw new Error('Project connection not found.')
      if (connection.kind === 'local') {
        writeLocalFile(project.folder, relativePath, content)
      } else {
        await writeRemoteFileAsync(
          connection.sshAlias!,
          project.folder,
          relativePath,
          content
        )
      }
    })
  )
  ipcMain.handle(
    'files:download',
    async (_event, projectId: string, relativePath: string) => {
      const project = store.getProjectForRuntime(projectId)
      if (!project) throw new Error('Project not found.')
      const connection = store.getConnection(project.connectionId)
      if (!connection) throw new Error('Project connection not found.')
      const result = await dialog.showSaveDialog(mainWindow!, {
        title: 'Download project file',
        defaultPath: join(app.getPath('downloads'), basename(relativePath))
      })
      if (result.canceled || !result.filePath) return false
      if (connection.kind === 'local') {
        await downloadLocalFileAsync(project.folder, relativePath, result.filePath)
      } else {
        await downloadRemoteFile(
          connection.sshAlias!,
          project.folder,
          relativePath,
          result.filePath
        )
      }
      return true
    }
  )
  ipcMain.handle(
    'files:show-in-folder',
    (_event, projectId: string, relativePath: string) => {
      const project = store.getProjectForRuntime(projectId)
      if (!project) throw new Error('Project not found.')
      const connection = store.getConnection(project.connectionId)
      if (connection?.kind !== 'local') {
        throw new Error('Only files stored on this Mac can be shown in Finder.')
      }
      shell.showItemInFolder(resolveLocalFilePath(project.folder, relativePath))
    }
  )

  ipcMain.handle('google-drive:status', (_event, projectId: string) =>
    googleDrive.status(projectId)
  )
  ipcMain.handle('google-drive:list-remotes', () => googleDrive.listRemotes())
  ipcMain.handle(
    'google-drive:connect',
    (_event, input: ConnectGoogleDriveInput) =>
      googleDrive.connect(input.projectId, input.remoteName, input.folderPath)
  )
  ipcMain.handle('google-drive:disconnect', (_event, projectId: string) => {
    googleDrive.disconnect(projectId)
  })
  ipcMain.handle('google-drive:open-folder', (_event, projectId: string) =>
    googleDrive.openFolder(projectId)
  )
  ipcMain.handle(
    'google-drive:upload-file',
    (_event, projectId: string, relativePath: string) =>
      googleDrive.uploadFile(projectId, relativePath)
  )
  ipcMain.handle(
    'google-drive:create-public-link',
    (_event, projectId: string, relativePath: string) =>
      googleDrive.createPublicLink(projectId, relativePath)
  )
  ipcMain.handle(
    'google-drive:remove-public-link',
    (_event, projectId: string, relativePath: string) =>
      googleDrive.removePublicLink(projectId, relativePath)
  )

  ipcMain.handle('port-forwards:list', (_event, connectionId: string) => {
    const connection = store.getConnection(connectionId)
    if (!connection || connection.kind !== 'ssh') {
      throw new Error('Choose a valid SSH connection.')
    }
    return portForwards.list(connectionId)
  })
  ipcMain.handle(
    'port-forwards:create',
    (_event, input: CreatePortForwardInput) => portForwards.create(input)
  )
  ipcMain.handle('port-forwards:start', (_event, id: string) => portForwards.start(id))
  ipcMain.handle('port-forwards:stop', (_event, id: string) => {
    portForwards.stop(id)
  })
  ipcMain.handle('port-forwards:delete', (_event, id: string) => {
    portForwards.delete(id)
  })

  ipcMain.handle('system:copy-text', (_event, text: string) => {
    clipboard.writeText(text)
  })
  ipcMain.handle('system:read-text', () => clipboard.readText())
  ipcMain.handle('system:open-project-folder', async (_event, projectId: string) => {
    const project = store.getProjectForRuntime(projectId)
    if (!project) throw new Error('Project not found.')
    const connection = store.getConnection(project.connectionId)
    if (connection?.kind !== 'local') {
      throw new Error('Remote projects do not have a local Finder folder.')
    }
    const error = await shell.openPath(project.folder)
    if (error) throw new Error(error)
  })
  ipcMain.handle('system:open-external', async (_event, rawUrl: string) => {
    await openExternalWebUrl(rawUrl)
  })

  ipcMain.handle(
    'remote-folders:list',
    (_event, connectionId: string, path?: string) => {
      const connection = store.getConnection(connectionId)
      if (!connection || connection.kind !== 'ssh' || !connection.sshAlias) {
        throw new Error('Choose a valid SSH connection.')
      }
      return listRemoteFoldersAsync(connection.sshAlias, path)
    }
  )

  ipcMain.handle('conversations:list', async (_event, projectId: string, query = '', hiddenCount = 0) => {
    const project = store.getProjectForRuntime(projectId)
    if (!project) throw new Error('Project not found.')
    const connection = store.getConnection(project.connectionId)
    if (!connection) throw new Error('Project connection not found.')
    return connection.kind === 'local'
      ? conversations.list(project.folder, query, hiddenCount)
      : remoteConversations.list(
          connection.sshAlias ?? connection.name,
          project.folder,
          query,
          hiddenCount
        )
  })
  ipcMain.handle(
    'conversations:get',
    async (_event, projectId: string, conversationId: string, query = '') => {
      const project = store.getProjectForRuntime(projectId)
      if (!project) throw new Error('Project not found.')
      const connection = store.getConnection(project.connectionId)
      if (!connection) throw new Error('Project connection not found.')
      return connection.kind === 'local'
        ? conversations.get(project.folder, conversationId, query)
        : remoteConversations.get(
            connection.sshAlias ?? connection.name,
            project.folder,
            conversationId,
            query
          )
    }
  )
}

if (!ownsSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })

  app
    .whenReady()
    .then(async () => {
      if (process.platform === 'darwin' && !app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
        app.dock?.setIcon(appIconPath)
      }
      protocol.handle(HTML_PREVIEW_SCHEME, (request) => interactiveHtml.handle(request))
      store = new Store(app.getPath('userData'))
      terminalDrops = new TerminalDropService(store, (progress) => {
        if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('terminal-drops:progress', progress)
      })
      store.syncConnections(discoverSshAliases())
      conversations = createConversationIndexer()
      remoteConversations = new RemoteConversationIndexer()
      metadata = new ProjectMetadataService(store)
      terminals = new TerminalManager(
        store,
        () => mainWindow,
        conversations,
        remoteConversations,
        metadata
      )
      powerSaving = new PowerSavingService({
        readSettings: () => store.getPowerSavingSettings(),
        saveSettings: (settings) => store.savePowerSavingSettings(settings),
        snapshot: () => terminals.powerSavingSnapshot(),
        suspend: async (id, cutoff, keepAtLeast, allowed) => {
          const session = store.getSessionWithoutOutput(id)
          const project = session ? store.getProjectForRuntime(session.projectId) : null
          if (!session || !project || !allowed()) return false
          if (session.profile === 'codex' && session.providerSessionId) {
            const agents = await codexSubagents.summary(session.providerSessionId, project.folder)
            if (agents.running || agents.limited || !agents.rootFound) return false
          }
          return terminals.suspendForPowerSaving(id, cutoff, keepAtLeast, allowed)
        },
        notify: (state) => { if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('power-saving:changed', state) }
      })
      const restoredLocalSessions = await terminals.prepareLocalSessionsAfterReboot()
      if (shutdownStarted) return
      if (restoredLocalSessions > 0) {
        console.info(
          `Prepared ${restoredLocalSessions} local tmux session${restoredLocalSessions === 1 ? '' : 's'} for on-demand recovery after reboot.`
        )
      }
      latex = new LatexProjectService(store, terminals, metadata)
      googleDrive = new GoogleDriveService(store)
      gitService = new GitService(store)
      portForwards = new PortForwardManager(store, () => {
        mainWindow?.webContents.send('port-forward:changed')
      })
      registerIpc()
      createWindow()
      powerSaving.start()
      void appUpdates.initialize()
      setTimeout(() => {
        void terminals.removeLegacyProjectQnaSessions().catch((error) => {
          console.warn('Could not retire legacy Project Q&A sessions:', error)
        })
      }, 1_000)
      powerMonitor.on('resume', () => {
        terminals.reconnectAfterWake()
      })
      void terminals
        .reconcileSessions()
        .catch(() => 0)
        .then(() => terminals.discoverSavedProviderSessions())

      app.on('activate', () => {
        if (!mainWindow) createWindow()
      })
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.stack || error.message : String(error)
      console.error(message)
      dialog.showErrorBox('PanePilot could not start', message)
      app.quit()
    })
}

let shutdownStarted = false
let shutdownComplete = false
app.on('before-quit', (event) => {
  if (shutdownComplete) return
  event.preventDefault()
  if (shutdownStarted) return
  shutdownStarted = true
  appUpdates.dispose()
  powerSaving?.dispose()
  terminalDrops?.shutdown()
  terminals?.shutdown()
  portForwards?.shutdown()
  conversations?.dispose()
  void Promise.all([pdfSnapshots.dispose(), remoteBrowsers.shutdown()]).catch((error) => {
    console.warn('Could not remove PDF snapshots during shutdown.', error)
  }).finally(() => {
    store?.close()
    shutdownComplete = true
    app.quit()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
