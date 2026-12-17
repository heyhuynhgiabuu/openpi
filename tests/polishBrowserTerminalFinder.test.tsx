import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrowserToolbar } from '../src/components/browser/BrowserToolbar'
import { FilePreviewToolbar } from '../src/components/FilePreviewToolbar'
import { TopBarMoreMenu } from '../src/components/TopBarMoreMenu'
import { sanitizeTerminalTitle } from '../src/components/terminal/shellIntegration'
import {
  applyTerminalCwdChange,
  applyTerminalTitleChange,
  type TermTab,
} from '../src/components/terminal/terminalTabs'
import { IPC } from '../src/lib/ipc'

const { showItemInFolder } = vi.hoisted(() => ({ showItemInFolder: vi.fn() }))
vi.mock('electron', () => ({ shell: { showItemInFolder } }))

import { registerRevealFileIpc } from '../electron/ipc/fileReveal'

const tempDirs: string[] = []
afterEach(() => {
  cleanup()
  showItemInFolder.mockReset()
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Slice 5: Browser controls, Terminal live title, and Reveal in Finder', () => {
  it('BrowserToolbar resets URL on Escape with stopPropagation and toggles mute', async () => {
    const parentKeyDown = vi.fn()
    const onToggleMute = vi.fn()
    const state = {
      url: 'https://example.test',
      title: 'Example',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      consoleErrorCount: 0,
      muted: false,
    }
    render(() => (
      <div onKeyDown={parentKeyDown}>
        <BrowserToolbar
          state={() => state}
          blockedReason={() => null}
          onNavigate={vi.fn()}
          onHistory={vi.fn()}
          onDevice={vi.fn()}
          onToggleMute={onToggleMute}
          onDevTools={vi.fn()}
          picking={() => false}
          onPickToggle={vi.fn()}
          capturing={() => false}
          onCapture={vi.fn()}
          agentControlling={() => false}
          onStopAgent={vi.fn()}
          onAttachConsole={vi.fn()}
        />
      </div>
    ))

    const input = screen.getByRole('textbox', { name: 'Address' }) as HTMLInputElement
    fireEvent.input(input, { target: { value: 'https://typed.test' } })
    await Promise.resolve()
    expect(input.value).toBe('https://typed.test')
    fireEvent.keyDown(input, { key: 'Escape' })
    await Promise.resolve()
    expect(input.value).toBe('https://example.test')
    expect(parentKeyDown).not.toHaveBeenCalled()

    const muteBtn = screen.getByRole('button', { name: 'Mute browser audio' })
    fireEvent.click(muteBtn)
    expect(onToggleMute).toHaveBeenCalledTimes(1)
  })

  it('sanitizes terminal OSC titles and respects tab.renamed and prompt-time CWD re-emits', () => {
    expect(sanitizeTerminalTitle('  vim\u0007\u202e  file.ts  ')).toBe('vim file.ts')
    expect(sanitizeTerminalTitle('   \u0000\u001b  ')).toBeNull()

    const tabs: TermTab[] = [
      { id: 't1', label: 'shell · openpi', cwd: '/tmp/openpi' },
      { id: 't2', label: 'My Custom', cwd: '/tmp/openpi', renamed: true },
    ]
    const titled = applyTerminalTitleChange(tabs, 't1', 'npm test')
    expect(titled[0]?.label).toBe('npm test')
    expect(titled[0]?.hasLiveTitle).toBe(true)

    // Same-cwd prompt re-emit preserves live OSC title.
    const sameCwd = applyTerminalCwdChange(titled, 't1', '/tmp/openpi')
    expect(sameCwd[0]?.label).toBe('npm test')

    // Real cd clears live title.
    const changedCwd = applyTerminalCwdChange(titled, 't1', '/tmp/other')
    expect(changedCwd[0]?.label).toBe('shell · other')
    expect(changedCwd[0]?.hasLiveTitle).toBe(false)

    // Renamed tab ignores OSC title changes.
    const renamed = applyTerminalTitleChange(tabs, 't2', 'ignored')
    expect(renamed[1]?.label).toBe('My Custom')
  })

  it('REVEAL_FILE enforces local workspace confinement and reveals valid paths', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-reveal-'))
    tempDirs.push(dir)
    const file = path.join(dir, 'hello.txt')
    fs.writeFileSync(file, 'hi')

    let activeCwd: string | null = dir
    const handlers = new Map<string, (e: unknown, raw: unknown) => Promise<void>>()
    registerRevealFileIpc({
      ipcMain: {
        handle: (ch: string, fn: (e: unknown, raw: unknown) => Promise<void>) =>
          handlers.set(ch, fn),
      } as never,
      getCwd: () => activeCwd,
      getMainWindow: () => null,
      getGitHost: vi.fn(),
      confirmHighRiskMutation: vi.fn(),
    })

    const handler = handlers.get(IPC.REVEAL_FILE)
    expect(handler).toBeDefined()
    await handler?.({}, { path: 'hello.txt' })
    expect(showItemInFolder).toHaveBeenCalledWith(path.resolve(dir, 'hello.txt'))

    await handler?.({}, { path: './' })
    expect(showItemInFolder).toHaveBeenCalledWith(fs.realpathSync(dir))

    await expect(handler?.({}, { path: '../outside.txt' })).rejects.toThrow('outside workspace')

    activeCwd = 'ssh://box//srv/app'
    await expect(handler?.({}, { path: 'hello.txt' })).rejects.toThrow('local workspaces')
  })

  it('hides Reveal in Finder for remote/readOnly surfaces and shows it for local files', async () => {
    const onReveal = vi.fn()
    const { unmount } = render(() => (
      <FilePreviewToolbar
        workspaceName="ws"
        relativePath="img.png"
        filename="img.png"
        truncated={false}
        readOnly={false}
        isImage={true}
        isMarkdown={false}
        isDirty={false}
        saveStatus="idle"
        formatOnSave={false}
        mode="preview"
        saving={false}
        truncatedFile={false}
        content={null}
        loading={false}
        onFormatOnSaveToggle={vi.fn()}
        onOpenFind={vi.fn()}
        onReveal={onReveal}
        onSave={vi.fn()}
        onSetMode={vi.fn()}
        onToggleSplit={vi.fn()}
        onClose={vi.fn()}
      />
    ))
    const revealBtn = screen.getByRole('button', { name: /Reveal in|Show in File Manager/i })
    fireEvent.click(revealBtn)
    expect(onReveal).toHaveBeenCalledTimes(1)
    unmount()

    render(() => (
      <TopBarMoreMenu
        sessionName="Remote"
        sessionPath="durable://1"
        workspacePath="ssh://box//srv/app"
        isPinned={false}
        onRename={vi.fn()}
        onNewSession={vi.fn()}
      />
    ))
    fireEvent.click(screen.getByRole('button', { name: /More session actions/i }))
    await Promise.resolve()
    expect(screen.queryByRole('menuitem', { name: /Reveal in|Show in File Manager/i })).toBeNull()
  })
})
