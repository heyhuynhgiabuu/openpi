import fs, { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerResourcesIpc } from '../electron/ipc/resources'
import { IPC, listDirectoryResultSchema } from '../src/lib/ipc'

type IpcHandler = (event: unknown, raw?: unknown) => unknown

function makeFakeIpc() {
  const handlers = new Map<string, IpcHandler>()
  const ipcMain = {
    handle: vi.fn((channel: string, handler: IpcHandler) => handlers.set(channel, handler)),
  }
  return { handlers, ipcMain }
}

describe('LIST_DIRECTORY symlink handling', () => {
  const tmpDirs: string[] = []
  const makeTmp = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    tmpDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  function listDirFor(workspace: string): IpcHandler {
    const { handlers, ipcMain } = makeFakeIpc()
    registerResourcesIpc({
      // SAFETY: the fake only needs handle(); tests never touch real IpcMain methods.
      ipcMain: ipcMain as never,
      activeWorkspacePath: () => workspace,
      getCwd: () => workspace,
      getDurableMainHost: () => null,
    })
    const listDir = handlers.get(IPC.LIST_DIRECTORY)
    if (!listDir) throw new Error('Expected LIST_DIRECTORY handler')
    return listDir
  }

  it('hides an escaping symlink inside a linked folder that stays inside', async () => {
    const workspace = makeTmp('openpi-ld-ws-')
    const outside = makeTmp('openpi-ld-out-')
    writeFileSync(join(outside, 'secret.md'), '# secret')
    mkdirSync(join(workspace, 'shared'))
    writeFileSync(join(workspace, 'shared', 'in.md'), '# in')
    symlinkSync(join(outside, 'secret.md'), join(workspace, 'shared', 'out.md'))
    symlinkSync(join(workspace, 'shared'), join(workspace, 'linked'))

    const listDir = listDirFor(workspace)
    const entries = listDirectoryResultSchema.parse(await listDir({}, { path: 'linked' }))
    expect(entries.map((e) => e.name)).toEqual(['in.md'])
  })

  it('lists a request path that is a symlink into the workspace but not one out', async () => {
    const workspace = makeTmp('openpi-ld-ws2-')
    const outside = makeTmp('openpi-ld-out2-')
    mkdirSync(join(workspace, 'inner'))
    mkdirSync(join(workspace, 'inner', 'sub'))
    writeFileSync(join(workspace, 'inner', 'sub', 'note.md'), '# note')
    mkdirSync(join(outside, 'sub'))
    writeFileSync(join(outside, 'sub', 'secret.md'), '# secret')
    symlinkSync(join(workspace, 'inner'), join(workspace, 'linked-in'))
    symlinkSync(outside, join(workspace, 'linked-out'))

    const listDir = listDirFor(workspace)
    const inside = listDirectoryResultSchema.parse(await listDir({}, { path: 'linked-in/sub' }))
    expect(inside.map((e) => e.name)).toEqual(['note.md'])
    expect(await listDir({}, { path: 'linked-out/sub' })).toEqual([])
  })

  it('hides symlink loops without throwing', async () => {
    const workspace = makeTmp('openpi-ld-ws3-')
    writeFileSync(join(workspace, 'ok.md'), '# ok')
    symlinkSync(join(workspace, 'b'), join(workspace, 'a'))
    symlinkSync(join(workspace, 'a'), join(workspace, 'b'))
    symlinkSync(join(workspace, 'self'), join(workspace, 'self'))

    const listDir = listDirFor(workspace)
    const entries = listDirectoryResultSchema.parse(await listDir({}, { path: '.' }))
    expect(entries.map((e) => e.name)).toEqual(['ok.md'])
  })

  it('does not stat or realpath regular entries', async () => {
    const workspace = makeTmp('openpi-ld-ws4-')
    writeFileSync(join(workspace, 'ok.md'), '# ok')
    mkdirSync(join(workspace, 'dir'))

    const statSpy = vi.spyOn(fs, 'statSync')
    const realpathSpy = vi.spyOn(fs, 'realpathSync')

    const listDir = listDirFor(workspace)
    const entries = listDirectoryResultSchema.parse(await listDir({}, { path: '.' }))
    expect(entries.map((e) => e.name).sort()).toEqual(['dir', 'ok.md'])

    const touchedEntry = (spy: typeof statSpy | typeof realpathSpy) =>
      spy.mock.calls.some((call) => {
        const p = String(call[0])
        return p.includes('ok.md') || p.endsWith(`${sep}dir`)
      })
    expect(touchedEntry(statSpy)).toBe(false)
    // realpathSync is still called once for cwd and once for the requested dir — not per entry.
    expect(realpathSpy).toHaveBeenCalled()
    expect(touchedEntry(realpathSpy)).toBe(false)
  })
})
