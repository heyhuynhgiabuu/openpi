import { contextBridge, ipcRenderer } from 'electron'

const isLocalSocket = process.argv.includes('--openpi-attach-local-socket')

contextBridge.exposeInMainWorld('openpiAttach', {
  isLocalSocket,
  loadToken: (): Promise<string | null> => ipcRenderer.invoke('openpi:attach:load-token'),
  saveToken: (token: string): Promise<void> =>
    ipcRenderer.invoke('openpi:attach:save-token', token),
  clearToken: (): Promise<void> => ipcRenderer.invoke('openpi:attach:clear-token'),
})
