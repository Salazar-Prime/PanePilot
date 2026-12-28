import { app, BrowserWindow, dialog, shell } from 'electron'
import { basename, dirname, join, posix } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Connection } from '../shared/types'
import type { RemoteBrowserContext, RemoteBrowserListing, RemoteBrowserTransfer, RemoteFileRequest } from '../shared/remoteBrowser'
import { listRemoteBrowserFiles, mutateRemoteBrowserFile, previewRemoteBrowserFile, remoteBrowserPath, uploadRemoteBrowserFiles } from './remote-browser-files'
import { validateDroppedFiles } from './terminal-drop-service'
import { downloadRemoteFile } from './remote-file-service'
import { PdfSnapshotStore } from './pdf-snapshot-store'
import { readProjectPdf, validatePdfPath } from './pdf-file-service'
import { SudoBrowserTransport } from './remote-browser-sudo-transport'
import { printLatexPdf } from './pdf-printer'
import { normalizeOptionalWebUrl } from './latex-paths'
import { isAppDocumentUrl, isTrustedIpcSender, type AppDocument } from './window-security'

const SUDO_IDLE_MS = 5 * 60_000
type SudoScope = {
  root: string
  owner: number
  controller: AbortController
  transport?: SudoBrowserTransport
  active: number
  timer?: ReturnType<typeof setTimeout>
}

type BrowserState = {
  window: BrowserWindow
  connection: Connection
  context: RemoteBrowserContext
  controller: AbortController
  owner: number
  reads: number
  pending: Set<() => void>
  history: RemoteBrowserTransfer[]
  listVersion: number
  writableListing: RemoteBrowserListing | null
  changingFile: boolean
  transfers: Map<string, AbortController>
  choosingDestination: boolean
  sudo?: SudoScope
}

/** Each window is scoped to one SSH host. Writes require a current non-sudo listing. */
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
      history: [], listVersion: 0, writableListing: null, changingFile: false, transfers: new Map(), choosingDestination: false
    }
    const contents = window.webContents
    const contentsId = contents.id
    this.states.set(contentsId, state)
    const cleanup = (): void => {
      state.listVersion++
      state.writableListing = null
      state.controller.abort()
      this.revokeSudo(state, false)
      for (const cancel of state.transfers.values()) cancel.abort()
      for (const start of [...state.pending]) start()
      this.disposeOwner(state.owner)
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

  async unlockSudo(event: Electron.IpcMainInvokeEvent, rawRoot: unknown, password: unknown): Promise<string> {
    const state = this.state(event)
    const root = remoteBrowserPath(rawRoot).replace(/\/$/, '')
    if (!root.startsWith('/')) throw new Error('Enter an absolute folder path below the filesystem root.')
    if (typeof password !== 'string' || Buffer.byteLength(password) > 1024 || /[\0\r\n]/.test(password)) {
      throw new Error('Enter a valid sudo password.')
    }
    if (state.sudo) throw new Error('Lock the current sudo session before unlocking another folder.')
    if (state.changingFile) throw new Error('Wait for the current file operation to finish.')
    const scope: SudoScope = { root, owner: ++this.ownerSequence, controller: new AbortController(), active: 0 }
    state.sudo = scope
    try {
      const opening = SudoBrowserTransport.open(this.alias(state), root, password, scope.controller.signal, () => {
        if (state.sudo === scope && scope.transport) this.revokeSudo(state)
      })
      password = undefined
      const transport = await opening
      if (scope.controller.signal.aborted || state.sudo !== scope) {
        transport.close()
        throw new Error('Sudo access was cancelled.')
      }
      scope.transport = transport
      state.listVersion++
      state.writableListing = null
      this.armSudoIdleTimer(state, scope)
      this.notifySudo(state, root)
      return root
    } catch (error) {
      if (state.sudo === scope) this.revokeSudo(state, false)
      throw error
    }
  }

  lockSudo(event: Electron.IpcMainInvokeEvent): void {
    this.revokeSudo(this.state(event))
  }

  private notifySudo(state: BrowserState, root: string | null): void {
    if (!state.window.isDestroyed() && !state.controller.signal.aborted) {
      state.window.webContents.send('remote-browser:sudo-scope', root)
    }
  }

  private disposeOwner(owner: number): void {
    const disposal = this.snapshots.disposeOwner(owner)
    this.disposals.add(disposal)
    void disposal.catch(() => {}).finally(() => this.disposals.delete(disposal))
  }

  private revokeSudo(state: BrowserState, notify = true): void {
    const scope = state.sudo
    if (!scope) return
    state.sudo = undefined
    clearTimeout(scope.timer)
    scope.controller.abort()
    scope.transport?.close()
    if (scope.transport) this.disposeOwner(scope.owner)
    if (notify) this.notifySudo(state, null)
  }

  private armSudoIdleTimer(state: BrowserState, scope: SudoScope): void {
    clearTimeout(scope.timer)
    if (!scope.active && state.sudo === scope) {
      scope.timer = setTimeout(() => this.revokeSudo(state), SUDO_IDLE_MS)
      scope.timer.unref()
    }
  }

  private sudoFor(state: BrowserState, path: string, leavingFolder = false): SudoScope | undefined {
    const scope = state.sudo
    if (!scope?.transport) return undefined
    if (path === scope.root || path.startsWith(scope.root + '/')) return scope
    if (!leavingFolder) throw new Error('This path is outside the unlocked folder.')
    this.revokeSudo(state)
    return undefined
  }

  private async withSudo<T>(state: BrowserState, scope: SudoScope, signal: AbortSignal,
    operation: (transport: SudoBrowserTransport, signal: AbortSignal) => Promise<T>): Promise<T> {
    const scopedSignal = AbortSignal.any([signal, scope.controller.signal])
    if (!scope.transport || scopedSignal.aborted) throw new Error('Sudo access is locked.')
    clearTimeout(scope.timer)
    scope.active++
    try {
      const value = await operation(scope.transport, scopedSignal)
      if (scopedSignal.aborted) throw new Error('Sudo access is locked.')
      return value
    } finally {
      scope.active--
      this.armSudoIdleTimer(state, scope)
    }
  }

  async list(event: Electron.IpcMainInvokeEvent, path: unknown, hidden: unknown) {
    const state = this.state(event)
    const target = remoteBrowserPath(path).replace(/\/$/, '') || '/'
    if (typeof hidden !== 'boolean') throw new Error('Invalid hidden-files option.')
    const scope = this.sudoFor(state, target, true)
    const version = ++state.listVersion
    if (target !== state.writableListing?.path || scope) state.writableListing = null
    const listing = await this.read(state, signal => scope
      ? this.withSudo(state, scope, signal, (transport, scopedSignal) => transport.list(target, hidden, scopedSignal))
      : listRemoteBrowserFiles(this.alias(state), target, hidden, signal))
    if (version === state.listVersion && !scope && !state.sudo) state.writableListing = listing
    return listing
  }

  async changeFile(event: Electron.IpcMainInvokeEvent, request: RemoteFileRequest): Promise<boolean> {
    const state = this.state(event)
    if (state.sudo) throw new Error('Sudo access is read-only.')
    if (state.changingFile) throw new Error('Wait for the current file operation to finish.')
    const listing = state.writableListing
    const entry = listing?.entries.find(item => item.path === request?.path)
    if (!listing || !entry || entry.symlink || entry.kind !== 'file' || !entry.revision ||
        entry.revision !== request.revision || posix.dirname(entry.path) !== listing.path) {
      throw new Error('Choose a regular file from the current folder. Refresh if it has changed.')
    }
    const { signal } = state.controller
    state.changingFile = true
    try {
      if (request.action === 'delete') {
        const { response } = await dialog.showMessageBox(state.window, {
          type: 'warning', message: `Delete “${entry.name}” permanently?`,
          detail: `${state.context.connectionName}\n${entry.path}\n\nThis file won’t go to the Trash. This cannot be undone.`,
          buttons: ['Cancel', 'Delete'], defaultId: 0, cancelId: 0, noLink: true
        })
        if (response !== 1) return false
        if (signal.aborted || state.writableListing !== listing || state.sudo) {
          throw new Error('The folder changed. Select the file again.')
        }
      }
      await mutateRemoteBrowserFile(this.alias(state), entry, request.action, request.name, signal)
      return true
    } finally { state.changingFile = false }
  }

  preview(event: Electron.IpcMainInvokeEvent, path: unknown) {
    const state = this.state(event)
    const target = remoteBrowserPath(path)
    const scope = this.sudoFor(state, target)
    return this.read(state, signal => scope
      ? this.withSudo(state, scope, signal, (transport, scopedSignal) => transport.preview(target, scopedSignal))
      : previewRemoteBrowserFile(this.alias(state), target, signal))
  }

  pdf(event: Electron.IpcMainInvokeEvent, rawPath: unknown, refresh: unknown) {
    const state = this.state(event)
    const path = remoteBrowserPath(rawPath)
    if (!path.startsWith('/') || typeof refresh !== 'boolean') throw new Error('Choose a PDF from the remote file list.')
    validatePdfPath(path.slice(1))
    const scope = this.sudoFor(state, path)
    if (scope) return this.read(state, signal => this.withSudo(state, scope, signal, (transport, scopedSignal) =>
      this.snapshots.acquire(scope.owner, path, async () => {
        const { bytes, modifiedAt } = await transport.pdf(path, scopedSignal)
        if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new Error('This file is not a valid PDF.')
        return { path, modifiedAt, size: bytes.length, dataBase64: bytes.toString('base64') }
      }, refresh)))
    const owner = state.owner
    return this.read(state, signal => this.snapshots.acquire(owner, path, async () => ({
      ...await readProjectPdf('/', state.connection, path.slice(1), signal), path
    }), refresh))
  }

  acceptPdf(event: Electron.IpcMainInvokeEvent, id: string) {
    const state = this.state(event)
    return this.snapshots.accept(state.sudo?.transport ? state.sudo.owner : state.owner, id)
  }
  async releasePdf(event: Electron.IpcMainInvokeEvent, id: string) {
    const state = this.state(event)
    await Promise.all([this.snapshots.release(state.owner, id, true),
      ...(state.sudo ? [this.snapshots.release(state.sudo.owner, id, true)] : [])])
  }
  async printPdf(event: Electron.IpcMainInvokeEvent, id: string) {
    const state = this.state(event)
    if (state.sudo?.transport) throw new Error('Download the elevated PDF before printing it.')
    const document = await this.snapshots.read(state.owner, id)
    await printLatexPdf(document)
  }

  private alias(state: BrowserState): string { return state.connection.sshAlias ?? state.connection.name }
  private notify(state: BrowserState): void {
    if (!state.window.isDestroyed() && !state.controller.signal.aborted) {
      state.window.webContents.send('remote-browser:transfers-changed', state.history)
    }
  }

  transferHistory(event: Electron.IpcMainInvokeEvent) { return this.state(event).history }
  cancelTransfer(event: Electron.IpcMainInvokeEvent, id: string): void { this.state(event).transfers.get(id)?.abort() }
  revealDownload(event: Electron.IpcMainInvokeEvent, id: string): void {
    const item = this.state(event).history.find(item => item.id === id && item.direction === 'download' && item.state === 'complete')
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
    const scope = this.sudoFor(state, path)
    if (state.choosingDestination || state.transfers.size >= 2) throw new Error('Wait for a transfer to finish before starting another.')
    const signal = state.controller.signal
    state.choosingDestination = true
    let destination: string | undefined
    try {
      const result = await dialog.showSaveDialog(state.window, {
        title: 'Download remote file', defaultPath: join(state.context.downloadDirectory, basename(path))
      })
      if (result.canceled || !result.filePath || signal.aborted || scope?.controller.signal.aborted) return
      destination = result.filePath
    } finally { state.choosingDestination = false }
    if ([...this.states.values()].some(other => other.history.some(item => item.state === 'downloading' && item.destination === destination))) {
      throw new Error('A download to that destination is already running.')
    }
    state.context.downloadDirectory = dirname(destination)
    const item: RemoteBrowserTransfer = { id: randomUUID(), direction: 'download', name: basename(path), destination,
      receivedBytes: 0, state: 'downloading' }
    void this.track(state, item, async signal => {
      const onProgress = (bytes: number) => { item.receivedBytes = bytes; this.notify(state) }
      if (scope) await this.withSudo(state, scope, signal,
        (transport, scopedSignal) => transport.download(path, destination, scopedSignal, onProgress))
      else await downloadRemoteFile(this.alias(state), '/', path, destination, { signal, onProgress })
    }, scope)
  }

  async upload(event: Electron.IpcMainInvokeEvent, directory: unknown, paths: string[]): Promise<number> {
    const state = this.state(event)
    if (state.sudo) throw new Error('Sudo access is read-only. Lock sudo before uploading.')
    if (typeof directory !== 'string' || !directory.startsWith('/') || directory !== state.writableListing?.path) {
      throw new Error('Open the destination folder before uploading.')
    }
    if (state.transfers.size + Number(state.choosingDestination) >= 2) {
      throw new Error('Wait for a transfer to finish before starting another.')
    }
    validateDroppedFiles(paths)
    const item: RemoteBrowserTransfer = { id: randomUUID(), direction: 'upload', name: basename(paths[0]),
      destination: directory, receivedBytes: 0, completedFiles: 0, totalFiles: paths.length, state: 'uploading' }
    await this.track(state, item, async signal => {
      const deadline = AbortSignal.timeout(15 * 60_000)
      try {
        await uploadRemoteBrowserFiles(this.alias(state), directory, paths, AbortSignal.any([signal, deadline]), progress => {
          Object.assign(item, progress)
          this.notify(state)
        })
      } catch (error) {
        if (deadline.aborted) throw new Error('Upload timed out after 15 minutes.')
        throw error
      }
    })
    return item.completedFiles ?? 0
  }

  private track(state: BrowserState, item: RemoteBrowserTransfer,
    operation: (signal: AbortSignal) => Promise<void>, scope?: SudoScope): Promise<void> {
    // Keep active transfers reachable even as shorter transfers fill the history.
    state.history = [item, ...state.history.filter(value => state.transfers.has(value.id)),
      ...state.history.filter(value => !state.transfers.has(value.id))].slice(0, 20)
    const controller = new AbortController()
    state.transfers.set(item.id, controller)
    this.notify(state)
    const transfer = (async () => {
      try {
        await operation(controller.signal)
        item.state = 'complete'
      } catch (error) {
        item.state = controller.signal.aborted || scope?.controller.signal.aborted ? 'cancelled' : 'error'
        if (item.state === 'error') {
          const detail = error instanceof Error ? error.message : String(error)
          item.error = detail.trim().split('\n').at(-1)?.replace(/^(ValueError|PermissionError|OSError): /, '')
        }
      } finally { state.transfers.delete(item.id); this.notify(state) }
    })()
    this.transfers.add(transfer)
    return transfer.finally(() => this.transfers.delete(transfer))
  }

  hasActiveTransfers(): boolean {
    return this.transfers.size > 0 || [...this.states.values()].some(state => state.choosingDestination || state.changingFile)
  }
  async shutdown(): Promise<void> {
    for (const state of this.states.values()) state.window.destroy()
    await Promise.allSettled([...this.transfers, ...this.disposals])
    await this.snapshots.dispose()
  }
}
