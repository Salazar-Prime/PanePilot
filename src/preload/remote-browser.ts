import { contextBridge, ipcRenderer } from 'electron'
import type { RemoteBrowserApi, RemoteBrowserDownload } from '../shared/remoteBrowser'

const api: RemoteBrowserApi = {
  context: () => ipcRenderer.invoke('remote-browser:context'),
  unlockSudo: (path, password) => ipcRenderer.invoke('remote-browser:unlock-sudo', path, password),
  lockSudo: () => ipcRenderer.invoke('remote-browser:lock-sudo'),
  onSudoScope: listener => {
    const receive = (_event: Electron.IpcRendererEvent, scope: string | null) => listener(scope)
    ipcRenderer.on('remote-browser:sudo-scope', receive)
    return () => ipcRenderer.removeListener('remote-browser:sudo-scope', receive)
  },
  list: (path, hidden) => ipcRenderer.invoke('remote-browser:list', path, hidden),
  preview: path => ipcRenderer.invoke('remote-browser:preview', path),
  getPdfSnapshot: (path, refresh = false) => ipcRenderer.invoke('remote-browser:pdf', path, refresh),
  acceptPdfSnapshot: id => ipcRenderer.invoke('remote-browser:accept-pdf', id),
  releasePdfSnapshot: id => ipcRenderer.invoke('remote-browser:release-pdf', id),
  printPdfSnapshot: id => ipcRenderer.invoke('remote-browser:print-pdf', id),
  download: path => ipcRenderer.invoke('remote-browser:download', path),
  cancelDownload: id => ipcRenderer.invoke('remote-browser:cancel-download', id),
  downloads: () => ipcRenderer.invoke('remote-browser:downloads'),
  revealDownload: id => ipcRenderer.invoke('remote-browser:reveal-download', id),
  openExternal: url => ipcRenderer.invoke('remote-browser:external', url),
  onDownloads: listener => {
    const receive = (_event: Electron.IpcRendererEvent, items: RemoteBrowserDownload[]) => listener(items)
    ipcRenderer.on('remote-browser:downloads-changed', receive)
    return () => ipcRenderer.removeListener('remote-browser:downloads-changed', receive)
  }
}
contextBridge.exposeInMainWorld('remoteBrowser', api)
