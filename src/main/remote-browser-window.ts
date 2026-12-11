import { app, BrowserWindow, dialog, shell } from 'electron'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Connection } from '../shared/types'
import type { RemoteBrowserContext, RemoteBrowserDownload } from '../shared/remoteBrowser'
import { listRemoteBrowserFiles, previewRemoteBrowserFile, remoteBrowserPath } from './remote-browser-files'
import { downloadRemoteFile } from './remote-file-service'
import { PdfSnapshotStore } from './pdf-snapshot-store'
import { readProjectPdf } from './pdf-file-service'
import { printLatexPdf } from './pdf-printer'
import { normalizeOptionalWebUrl } from './latex-paths'
import { isAppDocumentUrl, isTrustedIpcSender, type AppDocument } from './window-security'

type BrowserState = {
  window: BrowserWindow
  connection: Connection
  context: RemoteBrowserContext
  controller: AbortController
  owner: number
  reads: number
  pending: Set<() => void>
  downloads: RemoteBrowserDownload[]
  transfers: Map<string, AbortController>
  choosingDestination: boolean
}

/** Separate windows have read/download authority for one main-process-selected SSH host. */
export class RemoteBrowserWindows {
  private states = new Map<number, BrowserState>()
  private snapshots = new PdfSnapshotStore()
  private ownerSequence = 0
  private transfers = new Set<Promise<void>>()
  private disposals = new Set<Promise<void>>()

  constructor(private options: { document: AppDocument; rendererFile: string; devUrl: string | null; preload: string; icon: string }) {}

  trusts(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
    const state = this.states.get(event.sender.id)
    return Boolean(state && !state.controller.signal.aborted && isTrustedIpcSender(this.options.document, state.window.webContents, event))
  }

  private state(event: Electron.IpcMainInvokeEvent): BrowserState {
    if (!this.trusts(event)) throw new Error('Remote file browser is not available.')
    return this.states.get(event.sender.id)!
  }

  async open(connection: Connection, project: { name: string; folder: string } | null): Promise<void> {
    if (connection.kind !== 'ssh') throw new Error('Choose an SSH connection to explore remote files.')
    if (this.states.size >= 4) throw new Error('Close a remote file browser before opening another (maximum four).')
    const window = new BrowserWindow({
      width: 1180, height: 790, minWidth: 800, minHeight: 540,
      title: `${connection.name} — Remote files`, icon: this.options.icon, show: false,
      backgroundColor: '#090b10', titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 17, y: 17 },
      webPreferences: { preload: this.options.preload, sandbox: true, contextIsolation: true,
        nodeIntegration: false, nodeIntegrationInSubFrames: false }
    })
    const state: BrowserState = {
      window, connection: { ...connection },
      context: { connectionId: connection.id, connectionName: connection.name,
        projectName: project?.name ?? null, initialPath: project?.folder ?? '~', downloadDirectory: app.getPath('downloads') },
      controller: new AbortController(), owner: ++this.ownerSequence, reads: 0, pending: new Set(),
      downloads: [], transfers: new Map(), choosingDestination: false
    }
    const contents = window.webContents
    const contentsId = contents.id
    this.states.set(contentsId, state)
    const cleanup = (): void => {
      state.controller.abort()
      for (const cancel of state.transfers.values()) cancel.abort()
      for (const start of [...state.pending]) start()
      const disposal = this.snapshots.disposeOwner(state.owner)
      this.disposals.add(disposal)
      void disposal.catch(() => {}).finally(() => this.disposals.delete(disposal))
    }
    contents.on('will-navigate', (event) => {
      if (!isAppDocumentUrl(this.options.document, event.url)) event.preventDefault()
    })
    contents.on('will-redirect', (event) => {
      if (event.isMainFrame && !isAppDocumentUrl(this.options.document, event.url)) event.preventDefault()
    })
    contents.on('will-attach-webview', (event) => event.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument && isAppDocumentUrl(this.options.document, details.url)) {
        cleanup()
        state.controller = new AbortController()
        state.owner = ++this.ownerSequence
      }
    })
    contents.on('render-process-gone', cleanup)
    contents.once('destroyed', () => { cleanup(); this.states.delete(contentsId) })
    try {
      if (this.options.devUrl) await window.loadURL(this.options.devUrl)
      else await window.loadFile(this.options.rendererFile)
      if (!window.isDestroyed()) window.show()
    } catch (error) { window.destroy(); throw error }
  }

  private async read<T>(state: BrowserState, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const signal = state.controller.signal
    if (signal.aborted) throw new Error('Remote file browser closed.')
    if (state.pending.size >= 32) throw new Error('Too many remote reads. Wait for the current preview to finish.')
    if (state.reads >= 3) await new Promise<void>((resolve, reject) => {
      const start = (): void => {
        state.pending.delete(start)
        signal.removeEventListener('abort', start)
        if (signal.aborted) reject(new Error('Remote file browser closed.'))
        else { state.reads++; resolve() }
      }
      state.pending.add(start)
      signal.addEventListener('abort', start, { once: true })
    })
    else state.reads++
    try {
      const result = await operation(signal)
      if (signal.aborted) throw new Error('Remote file browser closed.')
      return result
    } finally {
      state.reads--
      if (state.reads < 3) state.pending.values().next().value?.()
    }
  }

  context(event: Electron.IpcMainInvokeEvent): RemoteBrowserContext { return this.state(event).context }

  list(event: Electron.IpcMainInvokeEvent, path: unknown, hidden: unknown) {
    const state = this.state(event)
    return this.read(state, signal => listRemoteBrowserFiles(this.alias(state), path, hidden, signal))
  }

  preview(event: Electron.IpcMainInvokeEvent, path: unknown) {
    const state = this.state(event)
    return this.read(state, signal => previewRemoteBrowserFile(this.alias(state), path, signal))
  }

  pdf(event: Electron.IpcMainInvokeEvent, rawPath: unknown, refresh: unknown) {
    const state = this.state(event)
    const path = remoteBrowserPath(rawPath)
    if (!path.startsWith('/') || typeof refresh !== 'boolean') throw new Error('Choose a PDF from the remote file list.')
    const owner = state.owner
    return this.read(state, signal => this.snapshots.acquire(owner, path, async () => ({
      ...await readProjectPdf('/', state.connection, path.slice(1), signal), path
    }), refresh))
  }

  acceptPdf(event: Electron.IpcMainInvokeEvent, id: string) { return this.snapshots.accept(this.state(event).owner, id) }
  releasePdf(event: Electron.IpcMainInvokeEvent, id: string) { return this.snapshots.release(this.state(event).owner, id, true) }
  async printPdf(event: Electron.IpcMainInvokeEvent, id: string) {
    const document = await this.snapshots.read(this.state(event).owner, id)
    await printLatexPdf(document)
  }

  private alias(state: BrowserState): string { return state.connection.sshAlias ?? state.connection.name }
  private notify(state: BrowserState): void {
    if (!state.window.isDestroyed()) state.window.webContents.send('remote-browser:downloads-changed', state.downloads)
  }

  downloads(event: Electron.IpcMainInvokeEvent) { return this.state(event).downloads }
  cancelDownload(event: Electron.IpcMainInvokeEvent, id: string): void { this.state(event).transfers.get(id)?.abort() }
  revealDownload(event: Electron.IpcMainInvokeEvent, id: string): void {
    const item = this.state(event).downloads.find(item => item.id === id && item.state === 'complete')
    if (item) shell.showItemInFolder(item.destination)
  }
  async external(event: Electron.IpcMainInvokeEvent, url: string): Promise<void> {
    this.state(event)
    const safe = normalizeOptionalWebUrl(url, 'External URL')
    if (safe) await shell.openExternal(safe)
  }

  async download(event: Electron.IpcMainInvokeEvent, rawPath: unknown): Promise<void> {
    const state = this.state(event)
    const path = remoteBrowserPath(rawPath)
    if (!path.startsWith('/')) throw new Error('Choose a file from the remote file list.')
    if (state.choosingDestination || state.transfers.size >= 2) throw new Error('Wait for a download to finish before starting another.')
    const signal = state.controller.signal
    state.choosingDestination = true
    let destination: string | undefined
    try {
      const result = await dialog.showSaveDialog(state.window, {
        title: 'Download remote file', defaultPath: join(state.context.downloadDirectory, basename(path))
      })
      if (result.canceled || !result.filePath || signal.aborted) return
      destination = result.filePath
    } finally { state.choosingDestination = false }
    if ([...this.states.values()].some(other => other.downloads.some(item => item.state === 'downloading' && item.destination === destination))) {
      throw new Error('A download to that destination is already running.')
    }
    state.context.downloadDirectory = dirname(destination)
    const item: RemoteBrowserDownload = { id: randomUUID(), path, name: basename(path), destination,
      receivedBytes: 0, state: 'downloading' }
    // Keep a slow in-flight download reachable while shorter transfers finish.
    state.downloads = [item, ...state.downloads.filter(value => value.state === 'downloading'),
      ...state.downloads.filter(value => value.state !== 'downloading')].slice(0, 20)
    const controller = new AbortController()
    state.transfers.set(item.id, controller)
    this.notify(state)
    const transfer = (async () => {
      try {
        await downloadRemoteFile(this.alias(state), '/', path, destination, {
          signal: controller.signal, onProgress: bytes => { item.receivedBytes = bytes; this.notify(state) }
        })
        item.state = 'complete'
      } catch (error) {
        item.state = controller.signal.aborted ? 'cancelled' : 'error'
        if (item.state === 'error') item.error = error instanceof Error ? error.message : String(error)
      } finally { state.transfers.delete(item.id); this.notify(state) }
    })()
    this.transfers.add(transfer)
    void transfer.finally(() => this.transfers.delete(transfer))
  }

  hasActiveDownloads(): boolean { return this.transfers.size > 0 || [...this.states.values()].some(state => state.choosingDestination) }
  async shutdown(): Promise<void> {
    for (const state of this.states.values()) state.window.destroy()
    await Promise.allSettled([...this.transfers, ...this.disposals])
    await this.snapshots.dispose()
  }
}
