import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanup, render } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => '0.7.0' },
  dialog: { showOpenDialog: vi.fn() },
  shell: { openExternal: vi.fn() },
}))

vi.mock('electron-updater', () => ({
  autoUpdater: {
    logger: null,
    autoDownload: false,
    autoInstallOnAppQuit: false,
    on: vi.fn(),
    checkForUpdates: vi.fn(),
    quitAndInstall: vi.fn(),
  },
}))

vi.mock('electron-log', () => ({
  default: { transports: { file: { level: 'info' } } },
}))

import { registerAgentReviewIpc } from '../electron/ipc/agentReview'
import { isGitMetadataPath } from '../electron/ipc/fileGuards'
import { registerResourcesIpc } from '../electron/ipc/resources'
import { registerThemeIpc } from '../electron/ipc/themes'
import { registerUpdateIpc } from '../electron/ipc/update'
import { registerSessionsIpc } from '../electron/session/ipc'
import { isAllowedReleaseUrl, openReleasePage } from '../electron/services/updater'
import { ChangelogModal } from '../src/components/ChangelogModal'
import { IPC } from '../src/lib/ipc'

type IpcHandler = (event: unknown, raw?: unknown) => unknown

function makeFakeIpc() {
  const handlers = new Map<string, IpcHandler>()
  const ipcMain = {
    handle: vi.fn((channel: string, handler: IpcHandler) => handlers.set(channel, handler)),
  }
  return { handlers, ipcMain }
}

describe('main-process IPC hardening', () => {
  const tmpDirs: string[] = []
  const originalOpenpi = window.openpi

  const makeTmp = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    tmpDirs.push(dir)
    return dir
  }

  afterEach(() => {
    cleanup()
    window.openpi = originalOpenpi
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop()
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  })

  it('pins APP_UPDATE_OPEN_RELEASE to OpenPi GitHub release pages', () => {
    expect(
      isAllowedReleaseUrl('https://github.com/heyhuynhgiabuu/openpi/releases/tag/v0.8.0')
    ).toBe(true)
    expect(isAllowedReleaseUrl('file:///etc/passwd')).toBe(false)
    expect(
      isAllowedReleaseUrl('https://github.com/heyhuynhgiabuu/openpi/releases/../../evil')
    ).toBe(false)
    expect(isAllowedReleaseUrl('https://github.com/heyhuynhgiabuu/openpi/%2e%2e/%2e%2e/evil')).toBe(
      false
    )
    expect(isAllowedReleaseUrl('https://github.com/heyhuynhgiabuu/openpi-evil/releases')).toBe(
      false
    )
    expect(isAllowedReleaseUrl('https://github.com/heyhuynhgiabuu/openpi/issues/1')).toBe(false)
    expect(isAllowedReleaseUrl('smb://attacker/share/pwn.exe')).toBe(false)
    expect(isAllowedReleaseUrl('https://evil.com/heyhuynhgiabuu/openpi/releases')).toBe(false)
    expect(isAllowedReleaseUrl('https://user@github.com/heyhuynhgiabuu/openpi/releases')).toBe(
      false
    )
    expect(() => openReleasePage('file:///System/Applications/Calculator.app')).toThrow()

    const { handlers, ipcMain } = makeFakeIpc()
    const openSpy = vi.fn()
    registerUpdateIpc({
      ipcMain: ipcMain as never,
      getMainWindow: () => null,
      getAppInfo: vi.fn() as never,
      checkPiUpdate: vi.fn() as never,
      installPiUpdate: vi.fn() as never,
      checkForAppUpdate: vi.fn() as never,
      openReleasePage: openSpy,
      quitAndInstall: vi.fn(),
      readChangelog: vi.fn(),
    })
    const handler = handlers.get(IPC.APP_UPDATE_OPEN_RELEASE)
    if (!handler) throw new Error('Expected APP_UPDATE_OPEN_RELEASE handler')
    expect(() => handler({}, { url: 'file:///etc/passwd' })).toThrow()
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('matches .git metadata case-insensitively in isGitMetadataPath', () => {
    expect(isGitMetadataPath('.git/config')).toBe(true)
    expect(isGitMetadataPath('.GIT/hooks/pre-commit')).toBe(true)
    expect(isGitMetadataPath('.gitignore')).toBe(false)
  })

  it('restricts theme IPC to canonical .json files under agentDir/themes and cwd/.pi/themes', () => {
    const agentDir = makeTmp('openpi-agent-')
    const workspace = makeTmp('openpi-ws-')
    const outside = makeTmp('openpi-out-')
    mkdirSync(join(agentDir, 'themes'), { recursive: true })
    mkdirSync(join(workspace, '.pi', 'themes'), { recursive: true })

    const globalTheme = join(agentDir, 'themes', 'dark.json')
    const projectTheme = join(workspace, '.pi', 'themes', 'proj.json')
    const secretJson = join(outside, 'auth.json')
    const symlinkTheme = join(agentDir, 'themes', 'escape.json')
    writeFileSync(globalTheme, JSON.stringify({ colors: { accent: '#112233' } }))
    writeFileSync(projectTheme, JSON.stringify({ colors: { accent: '#445566' } }))
    writeFileSync(secretJson, JSON.stringify({ colors: { accent: '#999999' } }))
    symlinkSync(secretJson, symlinkTheme)

    const { handlers, ipcMain } = makeFakeIpc()
    registerThemeIpc({
      ipcMain: ipcMain as never,
      getAgentDir: () => agentDir,
      getCwd: () => workspace,
    })
    const readColors = handlers.get(IPC.READ_THEME_COLORS)
    if (!readColors) throw new Error('Expected READ_THEME_COLORS handler')

    expect(readColors({}, globalTheme)).toMatchObject({ accent: '#112233' })
    expect(readColors({}, projectTheme)).toMatchObject({ accent: '#445566' })
    expect(readColors({}, secretJson)).toBeNull()
    expect(readColors({}, symlinkTheme)).toBeNull()
    expect(readColors({}, 123)).toBeNull()
  })

  it('blocks symlink directory traversal and symlink entries in LIST_DIRECTORY', async () => {
    const workspace = makeTmp('openpi-list-ws-')
    const outside = makeTmp('openpi-list-out-')
    writeFileSync(join(outside, 'secret.md'), '# secret')
    writeFileSync(join(workspace, 'ok.md'), '# ok')
    symlinkSync(outside, join(workspace, 'escape-dir'))
    symlinkSync(join(outside, 'secret.md'), join(workspace, 'escape.md'))

    const { handlers, ipcMain } = makeFakeIpc()
    registerResourcesIpc({
      ipcMain: ipcMain as never,
      activeWorkspacePath: () => workspace,
      getCwd: () => workspace,
      getDurableMainHost: () => null,
    })
    const listDir = handlers.get(IPC.LIST_DIRECTORY)
    if (!listDir) throw new Error('Expected LIST_DIRECTORY handler')

    expect(await listDir({}, { path: 'escape-dir' })).toEqual([])
    const rootEntries = (await listDir({}, { path: '.' })) as Array<{ name: string }>
    expect(rootEntries.map((e) => e.name)).toEqual(['ok.md'])

    // A `..`-prefixed name is a child directory, not a parent step.
    mkdirSync(join(workspace, '..drafts'))
    writeFileSync(join(workspace, '..drafts', 'note.md'), '# note')
    const drafts = (await listDir({}, { path: '..drafts' })) as Array<{ name: string }>
    expect(drafts.map((e) => e.name)).toEqual(['note.md'])
  })

  it('lists a symlink whose target stays inside the workspace, and drops a broken one', async () => {
    const workspace = makeTmp('openpi-list-ws2-')
    writeFileSync(join(workspace, 'ok.md'), '# ok')
    mkdirSync(join(workspace, 'docs'))
    writeFileSync(join(workspace, 'docs', 'note.md'), '# note')
    // Inside the workspace: an alias to a file and a linked folder are real content.
    symlinkSync(join(workspace, 'ok.md'), join(workspace, 'alias.md'))
    symlinkSync(join(workspace, 'docs'), join(workspace, 'linked-docs'))
    symlinkSync(join(workspace, 'gone.md'), join(workspace, 'broken.md'))

    const { handlers, ipcMain } = makeFakeIpc()
    registerResourcesIpc({
      ipcMain: ipcMain as never,
      activeWorkspacePath: () => workspace,
      getCwd: () => workspace,
      getDurableMainHost: () => null,
    })
    const listDir = handlers.get(IPC.LIST_DIRECTORY)
    if (!listDir) throw new Error('Expected LIST_DIRECTORY handler')

    const entries = (await listDir({}, { path: '.' })) as Array<{
      name: string
      isDirectory: boolean
    }>
    expect(entries).toEqual(
      expect.arrayContaining([
        { name: 'ok.md', path: 'ok.md', isDirectory: false },
        { name: 'alias.md', path: 'alias.md', isDirectory: false },
        { name: 'linked-docs', path: 'linked-docs', isDirectory: true },
      ])
    )
    expect(entries.map((e) => e.name)).not.toContain('broken.md')
  })

  it('fails closed in agentReview IPC when getCwd() is null and ignores renderer payload.cwd', () => {
    const { handlers, ipcMain } = makeFakeIpc()
    registerAgentReviewIpc({ ipcMain: ipcMain as never, getCwd: () => null })

    expect(handlers.get(IPC.AGENT_REVIEW_LIST)?.({})).toEqual({ changes: [] })
    expect(handlers.get(IPC.AGENT_REVIEW_REVERT_ALL)?.({})).toEqual({ changes: [] })
    expect(handlers.get(IPC.AGENT_REVIEW_CLEAR)?.({}, { cwd: '/some/other/repo' })).toEqual({
      changes: [],
    })
  })

  it('sanitizes ChangelogModal HTML with DOMPurify', async () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    window.openpi = {
      getChangelog: vi.fn(
        async () =>
          '# v0.8.0\n\n<script>window.__xss=1</script><img src=x onerror="window.__xss=2">Safe text'
      ),
    } as never

    render(() => <ChangelogModal open onClose={vi.fn()} />)
    await vi.waitFor(() => {
      const content = document.querySelector('.changelog-content')
      expect(content?.textContent).toContain('Safe text')
      expect(content?.querySelector('script')).toBeNull()
      expect(content?.innerHTML).not.toContain('onerror')
    })
  })

  it('validates SEND_PROMPT and only forwards once a session is active', async () => {
    const { handlers, ipcMain } = makeFakeIpc()
    const sendSidecar = vi.fn()
    const ensureActiveSession = vi.fn(async () => null as unknown)
    const deps = {
      ipcMain,
      getMainWindow: vi.fn(() => null),
      getAgentDir: vi.fn(() => '/agent'),
      outputBuffer: [],
      ensureActiveSession,
      sendSidecar,
      getSessionIndex: vi.fn(() => ({ listWorkspaces: vi.fn(() => []) })),
    }
    registerSessionsIpc(deps as unknown as Parameters<typeof registerSessionsIpc>[0])
    const send = handlers.get(IPC.SEND_PROMPT)
    if (!send) throw new Error('Expected SEND_PROMPT handler')

    await expect(send({}, { text: '' })).rejects.toThrow()
    await expect(send({}, { text: 42 })).rejects.toThrow()
    await expect(send({}, null)).rejects.toThrow()
    expect(ensureActiveSession).not.toHaveBeenCalled()

    await send({}, { text: 'hello' })
    expect(sendSidecar).not.toHaveBeenCalled()

    ensureActiveSession.mockResolvedValueOnce({ cwd: '/active' })
    await send({}, { text: 'hello' })
    expect(sendSidecar).toHaveBeenCalledWith({ type: 'prompt', text: 'hello' })
  })
})
