import { contextBridge, ipcRenderer } from 'electron'
import type { AccountState, DownloadProgress } from './index.d'

function listen<T>(channel: string, callback: (value: T) => void) {
  const handler = (_: Electron.IpcRendererEvent, value: T) => callback(value)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}
const api = {
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  },
  state: (): Promise<AccountState> => ipcRenderer.invoke('state'),
  account: (cb: (value: AccountState) => void) => listen('account', cb),
  logout: () => ipcRenderer.invoke('logout'),
  version: (): Promise<string> => ipcRenderer.invoke('version'),
  updateStatus: (): Promise<string> => ipcRenderer.invoke('update-status'),
  update: (cb: (status: string) => void) => listen('update', cb),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  catalog: (tab: 'library' | 'games') => ipcRenderer.invoke('catalog', tab),
  action: (id: string, action: 'play' | 'install', channel: string): Promise<boolean> =>
    ipcRenderer.invoke('action', id, action, channel),
  progress: (cb: (event: DownloadProgress) => void) => listen('progress', cb)
}
contextBridge.exposeInMainWorld('api', api)
export type LauncherAPI = typeof api
