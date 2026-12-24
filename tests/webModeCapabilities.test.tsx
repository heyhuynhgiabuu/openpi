// @vitest-environment jsdom
import { render } from '@solidjs/testing-library'
import { createRoot, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComposerHint } from '../src/components/composer/ComposerHint'
import { useComposerKeybindings } from '../src/components/composer/useComposerKeybindings'
import { FilePreviewToolbar } from '../src/components/FilePreviewToolbar'
import { useAppKeybindings } from '../src/hooks/useAppKeybindings'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'

afterEach(() => {
  vi.unstubAllGlobals()
  resetRuntimeCapabilities()
})

describe('Web-mode stub capability gating', () => {
  it('hides inline shell hint and leaves Cmd/Ctrl+Shift+X unintercepted when canRunInlineShell is false', () => {
    setRuntimeCapabilities({ isWebMode: true, canRunInlineShell: false })
    flush()
    const { container } = render(() => (
      <ComposerHint shellMode={false} isStreaming={false} queueMode="steer" />
    ))
    expect(container.textContent).not.toContain('shell')

    const setShellMode = vi.fn()
    const dispose = createRoot((d) => {
      useComposerKeybindings({
        input: () => '',
        isStreaming: () => false,
        shellMode: () => false,
        setShellMode,
        setPickerOpen: () => undefined,
        modelOpen: () => false,
        setModelOpen: () => undefined,
        modelSearchRef: () => undefined,
        textareaEl: () => undefined,
        closeFileMentionPicker: () => undefined,
        setSlashOpen: () => undefined,
        setSkillOpen: () => undefined,
        thinkingLevel: () => 'off',
        onThinkingLevel: () => undefined,
        onInput: () => undefined,
        onQueueMode: () => undefined,
      })
      return d
    })
    const event = new KeyboardEvent('keydown', {
      key: 'x',
      code: 'KeyX',
      metaKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    document.body.dispatchEvent(event)
    expect(setShellMode).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
    dispose()
  })

  it('omits newWorktreeSession palette command and shortcut when canCreateWorktree is false', () => {
    setRuntimeCapabilities({ isWebMode: true, canCreateWorktree: false })
    flush()
    const createNewSession = vi.fn(async () => undefined)
    let cleanup: (() => void) | undefined
    const dispose = createRoot((d) => {
      const kb = useAppKeybindings({
        customKeybindings: () => ({}),
        setCommandPaletteOpen: () => undefined,
        setTerminalOpen: () => undefined,
        setNewTerminalRequest: () => undefined,
        isSidePanelOpen: () => false,
        onToggleSidePanel: () => undefined,
        onToggleChangesPanel: () => undefined,
        toggleOverviewPanel: () => undefined,
        setFileSearchOpen: () => undefined,
        setFileFindOpen: () => undefined,
        openCustomizations: () => undefined,
        toggleSidebar: () => undefined,
        openFiles: () => [],
        activeFileIdx: () => 0,
        closeFile: () => undefined,
        triggerRename: undefined,
        isStreaming: () => false,
        createNewSession,
        openWorkspace: async () => undefined,
        openSshWorkspace: () => undefined,
      })
      expect(kb.paletteCommands().some((c) => c.id === 'newWorktreeSession')).toBe(false)
      cleanup = kb.setupKeydownHandler()
      return d
    })
    const event = new KeyboardEvent('keydown', {
      key: 'n',
      code: 'KeyN',
      altKey: true,
      shiftKey: true,
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
    document.body.dispatchEvent(event)
    expect(createNewSession).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
    cleanup?.()
    dispose()
  })

  it('hides reveal button in FilePreviewToolbar when onReveal is omitted', () => {
    const { queryByTitle, queryByLabelText } = render(() => (
      <FilePreviewToolbar
        workspaceName="repo"
        relativePath="README.md"
        filename="README.md"
        truncated={false}
        readOnly={false}
        isImage={false}
        isMarkdown={true}
        isHtml={false}
        isDirty={false}
        saveStatus="idle"
        formatOnSave={false}
        mode="preview"
        saving={false}
        truncatedFile={false}
        content="# hi"
        loading={false}
        onFormatOnSaveToggle={() => undefined}
        onOpenFind={() => undefined}
        onSave={() => undefined}
        onSetMode={() => undefined}
        onToggleSplit={() => undefined}
        onClose={() => undefined}
      />
    ))
    expect(queryByTitle(/Reveal/i)).toBeNull()
    expect(queryByLabelText(/Reveal/i)).toBeNull()
  })
})
