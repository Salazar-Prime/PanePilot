import type { FileEntry, FilePreview, PdfSnapshot } from './types'

export interface RemoteBrowserOpenInput { projectId?: string; connectionId?: string }
export interface RemoteBrowserContext {
  connectionId: string
  connectionName: string
  projectName: string | null
  initialPath: string
  downloadDirectory: string
}
export interface RemoteBrowserEntry extends FileEntry { modifiedAt: string; symlink: boolean; revision?: string }
export type RemoteFileAction = 'rename' | 'duplicate' | 'delete'
export interface RemoteFileRequest {
  action: RemoteFileAction
  path: string
  revision: string
  name?: string
}
export interface RemoteBrowserListing {
  path: string
  parentPath: string | null
  homePath: string
  entries: RemoteBrowserEntry[]
  truncated: boolean
}
export interface RemoteBrowserTransfer {
  id: string
  direction: 'download' | 'upload'
  name: string
  destination: string
  receivedBytes: number
  totalBytes?: number
  completedFiles?: number
  totalFiles?: number
  state: 'downloading' | 'uploading' | 'complete' | 'cancelled' | 'error'
  error?: string
}
export interface RemoteBrowserApi {
  context(): Promise<RemoteBrowserContext>
  unlockSudo(path: string, password: string): Promise<string>
  lockSudo(): Promise<void>
  onSudoScope(listener: (scope: string | null) => void): () => void
  list(path: string, showHidden: boolean): Promise<RemoteBrowserListing>
  preview(path: string): Promise<FilePreview>
  getPdfSnapshot(path: string, refresh?: boolean): Promise<PdfSnapshot>
  acceptPdfSnapshot(id: string): Promise<void>
  releasePdfSnapshot(id: string): Promise<void>
  printPdfSnapshot(id: string): Promise<void>
  download(path: string): Promise<void>
  upload(directory: string, files: File[]): Promise<number>
  changeFile(request: RemoteFileRequest): Promise<boolean>
  cancelTransfer(id: string): Promise<void>
  transfers(): Promise<RemoteBrowserTransfer[]>
  revealDownload(id: string): Promise<void>
  openExternal(url: string): Promise<void>
  onTransfers(listener: (items: RemoteBrowserTransfer[]) => void): () => void
}

// Only these channels are available to the separate browser window. Its
// preload never exposes project/terminal mutations or arbitrary IPC.
export const REMOTE_BROWSER_CHANNELS = [
  'remote-browser:unlock-sudo', 'remote-browser:lock-sudo',
  'remote-browser:context', 'remote-browser:list', 'remote-browser:preview', 'remote-browser:change-file',
  'remote-browser:pdf', 'remote-browser:accept-pdf', 'remote-browser:release-pdf',
  'remote-browser:print-pdf', 'remote-browser:download', 'remote-browser:upload', 'remote-browser:cancel-transfer',
  'remote-browser:transfers', 'remote-browser:reveal-download', 'remote-browser:external'
] as const
