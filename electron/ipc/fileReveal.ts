/**
 * fileReveal — local-only REVEAL_FILE handler (shell.showItemInFolder).
 * Split from files.ts to stay under the 300-LOC rule.
 */
import fs from 'node:fs'
import path from 'node:path'
import { shell } from 'electron'
import { IPC, revealFileRequestSchema } from '../../src/lib/ipc'
import { isRemoteWorkspaceKey } from '../../src/lib/workspaceLocation'
import { resolveWorkspacePath } from '../services/workspacePath'
import type { FileIpcDeps } from './files'

export function registerRevealFileIpc(deps: FileIpcDeps): void {
  deps.ipcMain.handle(IPC.REVEAL_FILE, async (_event, raw: unknown): Promise<void> => {
    const parsed = revealFileRequestSchema.parse(raw)
    const cwd = deps.getCwd()
    if (!cwd) {
      throw new Error('No active workspace')
    }
    if (isRemoteWorkspaceKey(cwd)) {
      throw new Error('Reveal in file manager is only available for local workspaces')
    }
    const workspaceRoot = path.resolve(cwd)
    const lexicalTarget = path.resolve(workspaceRoot, parsed.path)
    const full =
      lexicalTarget === workspaceRoot
        ? fs.realpathSync(workspaceRoot)
        : resolveWorkspacePath(cwd, parsed.path, 'reveal')
    if (!fs.existsSync(full)) {
      throw new Error(`Path does not exist: ${parsed.path}`)
    }
    shell.showItemInFolder(full)
  })
}
