import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { RemoteBrowserApi, RemoteBrowserTransfer } from '../shared/remoteBrowser'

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
  changeFile: request => ipcRenderer.invoke('remote-browser:change-file', request),
  getPdfSnapshot: (path, refresh = false) => ipcRenderer.invoke('remote-browser:pdf', path, refresh),
  acceptPdfSnapshot: id => ipcRenderer.invoke('remote-browser:accept-pdf', id),
  releasePdfSnapshot: id => ipcRenderer.invoke('remote-browser:release-pdf', id),
  printPdfSnapshot: id => ipcRenderer.invoke('remote-browser:print-pdf', id),
  download: path => ipcRenderer.invoke('remote-browser:download', path),
  upload: async (directory, files) => {
    const paths = Array.from(files, file => webUtils.getPathForFile(file))
    if (!paths.length || paths.some(path => !path)) throw new Error('Choose files saved on this computer.')
    return ipcRenderer.invoke('remote-browser:upload', directory, paths)
  },
  cancelTransfer: id => ipcRenderer.invoke('remote-browser:cancel-transfer', id),
  transfers: () => ipcRenderer.invoke('remote-browser:transfers'),
  revealDownload: id => ipcRenderer.invoke('remote-browser:reveal-download', id),
  openExternal: url => ipcRenderer.invoke('remote-browser:external', url),
  onTransfers: listener => {
    const receive = (_event: Electron.IpcRendererEvent, items: RemoteBrowserTransfer[]) => listener(items)
    ipcRenderer.on('remote-browser:transfers-changed', receive)
    return () => ipcRenderer.removeListener('remote-browser:transfers-changed', receive)
  }
}
contextBridge.exposeInMainWorld('remoteBrowser', api)
