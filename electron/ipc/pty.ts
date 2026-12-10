import type { IpcMain } from 'electron'
import {
  IPC,
  ptyCloseSchema,
  ptyCreateSchema,
  ptyResizeSchema,
  ptyWriteSchema,
} from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import type { PtyHost } from '../services/ptyHost'

type PtyHostInstance = InstanceType<typeof PtyHost>

interface PtyIpcDeps {
  ipcMain: IpcMain
  getCwd: () => string | null
  hasPtyHost: () => boolean
  getPtyHost: () => Promise<PtyHostInstance>
}

export function registerPtyIpc(deps: PtyIpcDeps): void {
  deps.ipcMain.handle(IPC.PTY_CREATE, async (_event, raw: unknown): Promise<string> => {
    const { cols, rows } = ptyCreateSchema.parse(raw)
    const cwd = deps.getCwd()
    if (!cwd) throw new Error('No active workspace')
    if (isRemoteWorkspaceKey(cwd)) {
      throw new Error(
        'Integrated terminal is not yet supported for remote SSH workspaces (Phase 9.1).'
      )
    }
    return (await deps.getPtyHost()).create(cwd, cols, rows)
  })

  deps.ipcMain.on(IPC.PTY_WRITE, (_event, raw: unknown) => {
    const { id, data } = ptyWriteSchema.parse(raw)
    if (deps.hasPtyHost()) void deps.getPtyHost().then((host) => host.write(id, data))
  })

  deps.ipcMain.on(IPC.PTY_RESIZE, (_event, raw: unknown) => {
    const { id, cols, rows } = ptyResizeSchema.parse(raw)
    if (deps.hasPtyHost()) void deps.getPtyHost().then((host) => host.resize(id, cols, rows))
  })

  deps.ipcMain.on(IPC.PTY_CLOSE, (_event, raw: unknown) => {
    const { id } = ptyCloseSchema.parse(raw)
    if (deps.hasPtyHost()) void deps.getPtyHost().then((host) => host.close(id))
  })
}
