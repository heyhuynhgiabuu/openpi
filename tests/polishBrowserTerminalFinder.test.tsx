import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FilePreviewToolbar } from '../src/components/FilePreviewToolbar'
import { TopBarMoreMenu } from '../src/components/TopBarMoreMenu'
import { sanitizeTerminalTitle } from '../src/components/terminal/shellIntegration'
import {
  applyTerminalCwdChange,
  applyTerminalTitleChange,
  type TermTab,
} from '../src/components/terminal/terminalTabs'

afterEach(() => {
  cleanup()
})

describe('Slice 5: Terminal live title and Reveal in Finder UI', () => {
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

    const sameCwd = applyTerminalCwdChange(titled, 't1', '/tmp/openpi')
    expect(sameCwd[0]?.label).toBe('npm test')

    const changedCwd = applyTerminalCwdChange(titled, 't1', '/tmp/other')
    expect(changedCwd[0]?.label).toBe('shell · other')
    expect(changedCwd[0]?.hasLiveTitle).toBe(false)

    const renamed = applyTerminalTitleChange(tabs, 't2', 'ignored')
    expect(renamed[1]?.label).toBe('My Custom')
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
