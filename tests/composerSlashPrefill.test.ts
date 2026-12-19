import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useComposerPickers } from '../src/components/composer/useComposerPickers'
import type { CoreSlashCommand } from '../src/lib/coreCommands'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function stubAnimationFrame() {
  const callbacks: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    callbacks.push(cb)
    return callbacks.length
  })
  return () => {
    const queue = callbacks.splice(0)
    queue.forEach((cb) => cb(0))
  }
}

function makePickersHarness(
  initialInput: string,
  commands: CoreSlashCommand[],
  textareaEl: HTMLTextAreaElement
) {
  vi.stubGlobal('openpi', {
    onSessionReady: () => () => undefined,
    listSlashCommands: async () => [],
    listSkills: async () => [],
  })
  const [input, setInput] = createSignal(initialInput)
  const dispose = createRoot((d) => {
    const pickers = useComposerPickers({
      cwd: () => '/tmp/ws',
      input,
      shellMode: () => false,
      onInput: (next) => setInput(next),
      attachedPaths: () => new Set<string>(),
      onAddFile: vi.fn(),
      onAddSkill: vi.fn(),
      availableAgentTypes: () => [],
      textareaEl: () => textareaEl,
      coreCommands: () => commands,
    })
    return { d, pickers }
  })
  return {
    input,
    setInput,
    pickers: dispose.pickers,
    dispose: dispose.d,
  }
}

describe('useComposerPickers applySlashCommand core command handling', () => {
  it('preserves /name prefill and focuses textarea at end of input', () => {
    const flushRaf = stubAnimationFrame()
    const focus = vi.fn()
    const setSelectionRange = vi.fn()
    // SAFETY: minimal textarea double supplying only value, focus, and setSelectionRange.
    const textarea = { value: '', focus, setSelectionRange } as unknown as HTMLTextAreaElement

    const harnessRef: { current?: ReturnType<typeof makePickersHarness> } = {}
    const nameCmd: CoreSlashCommand = {
      id: 'session.name',
      slash: 'name',
      name: '/name',
      description: 'Set session name',
      category: 'session',
      onSelect: (arg) => {
        if (!arg) {
          harnessRef.current?.setInput('/name ')
          textarea.value = '/name '
          return true
        }
        return true
      },
    }
    const h = makePickersHarness('/name', [nameCmd], textarea)
    harnessRef.current = h

    try {
      h.pickers.applySlashCommand({ name: '/name', description: 'Set session name' })
      flush()
      expect(h.input()).toBe('/name ')
      flushRaf()
      expect(setSelectionRange).toHaveBeenCalledWith(6, 6)
      expect(focus).toHaveBeenCalledTimes(1)
    } finally {
      h.dispose()
    }
  })

  it('clears input without refocusing textarea for non-prefill core commands', () => {
    const flushRaf = stubAnimationFrame()
    const focus = vi.fn()
    const setSelectionRange = vi.fn()
    // SAFETY: minimal textarea double supplying only value, focus, and setSelectionRange.
    const textarea = { value: '', focus, setSelectionRange } as unknown as HTMLTextAreaElement
    const onSelect = vi.fn(() => true)
    const compactCmd: CoreSlashCommand = {
      id: 'session.compact',
      slash: 'compact',
      name: '/compact',
      description: 'Compact session',
      category: 'session',
      onSelect,
    }
    const h = makePickersHarness('/compact keep tests', [compactCmd], textarea)

    try {
      h.pickers.applySlashCommand({ name: '/compact', description: 'Compact session' })
      flush()
      expect(onSelect).toHaveBeenCalledWith('keep tests')
      expect(h.input()).toBe('')
      flushRaf()
      expect(focus).not.toHaveBeenCalled()
      expect(setSelectionRange).not.toHaveBeenCalled()
    } finally {
      h.dispose()
    }
  })

  it('falls back to formatted slash command when core command returns false', () => {
    const flushRaf = stubAnimationFrame()
    const focus = vi.fn()
    const setSelectionRange = vi.fn()
    // SAFETY: minimal textarea double supplying only value, focus, and setSelectionRange.
    const textarea = {
      value: '/custom ',
      focus,
      setSelectionRange,
    } as unknown as HTMLTextAreaElement
    const customCmd: CoreSlashCommand = {
      id: 'test.custom',
      slash: 'custom',
      name: '/custom',
      description: 'Custom command',
      category: 'session',
      onSelect: () => false,
    }
    const h = makePickersHarness('/custom', [customCmd], textarea)

    try {
      h.pickers.applySlashCommand({ name: '/custom', description: 'Custom command' })
      flush()
      expect(h.input()).toBe('/custom ')
      flushRaf()
      expect(setSelectionRange).toHaveBeenCalledWith(8, 8)
      expect(focus).toHaveBeenCalledTimes(1)
    } finally {
      h.dispose()
    }
  })
})
