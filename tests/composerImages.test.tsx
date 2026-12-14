// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js'
import { render } from '@solidjs/web'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ImageChip } from '../src/components/composer/Chips'
import { SendButton } from '../src/components/composer/SendButton'
import { createSessionActions, type SessionActionDeps } from '../src/hooks/session/sessionActions'
import { useAppFileManager } from '../src/hooks/useAppFileManager'
import type { AttachedImage } from '../src/lib/attachedImages'
import type { PromptImage } from '../src/lib/ipc'

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const image: AttachedImage = {
  id: 'img-1',
  data: PNG_1PX,
  mimeType: 'image/png',
  name: 'shot.png',
}

describe('ImageChip', () => {
  const containers: HTMLElement[] = []
  afterEach(() => containers.splice(0).forEach((el) => el.remove()))

  it('renders the thumbnail and name, and × removes by id', () => {
    const onRemove = vi.fn()
    const container = document.createElement('div')
    containers.push(container)
    document.body.append(container)
    render(() => <ImageChip image={image} onRemove={onRemove} />, container)
    const thumb = container.querySelector<HTMLImageElement>('.ctx-chip-thumb')
    expect(thumb?.src).toBe(`data:image/png;base64,${PNG_1PX}`)
    expect(thumb?.getAttribute('aria-hidden')).toBe('true')
    expect(container.textContent).toContain('shot.png')
    const remove = container.querySelector<HTMLButtonElement>('.ctx-chip-remove')
    remove?.click()
    expect(onRemove).toHaveBeenCalledTimes(1)
  })
})

describe('SendButton with images', () => {
  const containers: HTMLElement[] = []
  afterEach(() => containers.splice(0).forEach((el) => el.remove()))

  function renderButton(overrides: { input?: string; count?: number; shellMode?: boolean }) {
    const container = document.createElement('div')
    containers.push(container)
    document.body.append(container)
    render(
      () => (
        <SendButton
          isStreaming={false}
          isShellRunning={false}
          shellMode={overrides.shellMode ?? false}
          input={overrides.input ?? ''}
          attachedFilesCount={0}
          lineCommentsCount={0}
          browserElementsCount={0}
          browserContextCount={0}
          attachedImagesCount={overrides.count ?? 0}
          loadedSkillsCount={0}
          onSend={() => {}}
          onShellSend={() => {}}
          onAbort={() => {}}
        />
      ),
      container
    )
    return container.querySelector<HTMLButtonElement>('.composer-send-btn')
  }

  it('is enabled with empty input when images are attached', () => {
    expect(renderButton({ input: '', count: 1 })?.disabled).toBe(false)
  })

  it('is disabled with empty input and no images', () => {
    expect(renderButton({ input: '', count: 0 })?.disabled).toBe(true)
  })

  it('stays disabled in shell mode with empty input even with images', () => {
    expect(renderButton({ input: '', count: 2, shellMode: true })?.disabled).toBe(true)
  })
})

describe('session send with images', () => {
  afterEach(() => vi.unstubAllGlobals())

  const IMAGE: PromptImage = { data: PNG_1PX, mimeType: 'image/png' }

  function setup(queueMode: 'prompt' | 'steer' | 'followup', inputText: string) {
    const channel = async (_text: string, _prefix?: string, _images?: PromptImage[]) => {}
    const prompt = vi.fn(channel)
    const steer = vi.fn(channel)
    const followUp = vi.fn(channel)
    vi.stubGlobal('openpi', { prompt, steer, followUp })
    const deps = {
      refs: {
        justSentPrompt: false,
        currentModelName: null,
        currentTurnStartMs: null,
        textareaEl: undefined,
      },
      input: () => inputText,
      setInput: vi.fn(),
      ready: () => ({ sessionFile: '/tmp/s.jsonl' }),
      queueMode: () => queueMode,
      isShellRunning: () => false,
      setIsShellRunning: vi.fn(),
      currentModel: () => null,
      setCurrentModel: vi.fn(),
      setModels: vi.fn(),
      setError: vi.fn(),
      setMessages: vi.fn(),
      setThinkingLevelState: vi.fn(),
      setSessionNameState: vi.fn(),
      setBranchLeafId: vi.fn(),
      refreshContextUsage: vi.fn(async () => {}),
      remoteSync: { markLocalActivity: vi.fn() },
      sessionHistory: { loadInitialMessages: vi.fn() },
    } satisfies SessionActionDeps
    return { actions: createSessionActions(deps), prompt, steer, followUp }
  }

  it('sends image-only prompts with images as the third arg', async () => {
    const { actions, prompt } = setup('prompt', '')
    await actions.send(undefined, undefined, [IMAGE])
    expect(prompt).toHaveBeenCalledWith('', undefined, [IMAGE])
  })

  it('omits the third arg entirely when no images are attached', async () => {
    const { actions, prompt } = setup('prompt', 'hello')
    await actions.send()
    const call = prompt.mock.calls[0]
    expect(call).toHaveLength(2)
    expect(call?.[0]).toBe('hello')
  })

  it('routes steer and followup with images too', async () => {
    const steerWorld = setup('steer', 'look at this')
    await steerWorld.actions.send(undefined, undefined, [IMAGE])
    expect(steerWorld.steer).toHaveBeenCalledWith('look at this', undefined, [IMAGE])
    expect(steerWorld.prompt).not.toHaveBeenCalled()

    const followWorld = setup('followup', '')
    await followWorld.actions.send(undefined, undefined, [IMAGE])
    expect(followWorld.followUp).toHaveBeenCalledWith('', undefined, [IMAGE])
  })

  it('still refuses a fully empty send', async () => {
    const { actions, prompt } = setup('prompt', '')
    await actions.send()
    expect(prompt).not.toHaveBeenCalled()
  })
})

describe('useAppFileManager session key guard', () => {
  const setup = () => {
    const send = vi.fn()
    let key: string | null = 'durable://1'
    const { fm, dispose } = createRoot((d) => ({
      fm: useAppFileManager({
        cwd: () => '/repo',
        input: () => '',
        send,
        sessionKey: () => key,
      }),
      dispose: d,
    }))
    return {
      send,
      fm,
      dispose,
      setKey: (k: string | null) => {
        key = k
      },
    }
  }

  const startCapture = (fm: ReturnType<typeof useAppFileManager>) => {
    let resolveOp: () => void = () => {}
    const op = new Promise<void>((resolve) => {
      resolveOp = resolve
    }).then(() => {
      fm.addAttachedImage({ data: PNG_1PX, mimeType: 'image/png', name: 'shot.png' })
    })
    fm.trackPendingImage(op)
    return { resolveOp }
  }

  it('abandons the send when the conversation changes mid-capture', async () => {
    const { send, fm, dispose, setKey } = setup()
    try {
      const { resolveOp } = startCapture(fm)
      const p = fm.handleSend()
      setKey('durable://2')
      resolveOp()
      await p
      flush()
      expect(send).not.toHaveBeenCalled()
      expect(fm.attachedImages()).toHaveLength(1)
    } finally {
      dispose()
    }
  })

  it('sends the captured image when the conversation is unchanged', async () => {
    const { send, fm, dispose } = setup()
    try {
      const { resolveOp } = startCapture(fm)
      const p = fm.handleSend()
      resolveOp()
      await p
      flush()
      expect(send).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith(undefined, undefined, [
        { data: PNG_1PX, mimeType: 'image/png' },
      ])
      expect(fm.attachedImages()).toHaveLength(0)
    } finally {
      dispose()
    }
  })

  it('loses nothing when the conversation changes mid file-read', async () => {
    const originalOpenPi = window.openpi
    let releaseRead: (content: { content: string } | null) => void = () => {}
    let onRead: () => void = () => {}
    let readStartedResolve: () => void = () => {}
    const readStarted = new Promise<void>((resolve) => {
      readStartedResolve = resolve
    })
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      writable: true,
      value: {
        ...originalOpenPi,
        readFile: () => {
          // Flip the key from INSIDE the read so the bail happens after the
          // async file-read await — the read-then-clear path under test.
          onRead()
          return new Promise((resolve) => {
            releaseRead = resolve
          })
        },
      },
    })
    try {
      const { send, fm, dispose, setKey } = setup()
      try {
        fm.addAttachedFile('src/a.ts')
        fm.addAttachedImage({ data: PNG_1PX, mimeType: 'image/png', name: 'shot.png' })
        flush()
        onRead = () => {
          setKey('durable://2')
          readStartedResolve()
        }
        const p = fm.handleSend()
        await readStarted
        releaseRead({ content: 'hello' })
        await p
        flush()
        expect(send).not.toHaveBeenCalled()
        expect(fm.attachedFiles()).toEqual(['src/a.ts'])
        expect(fm.attachedImages()).toHaveLength(1)
      } finally {
        dispose()
      }
    } finally {
      Object.defineProperty(window, 'openpi', {
        configurable: true,
        writable: true,
        value: originalOpenPi,
      })
    }
  })
})
