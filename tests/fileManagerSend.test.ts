// @vitest-environment jsdom
import { createRoot, flush } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'

import { useAppFileManager } from '../src/hooks/useAppFileManager'

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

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

  it('keeps files attached mid-read out of the send instead of wiping them', async () => {
    const originalOpenPi = window.openpi
    let releaseRead: (content: { content: string } | null) => void = () => {}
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
          readStartedResolve()
          return new Promise((resolve) => {
            releaseRead = resolve
          })
        },
      },
    })
    try {
      const { send, fm, dispose } = setup()
      try {
        fm.addAttachedFile('src/a.ts')
        flush()
        const p = fm.handleSend()
        await readStarted
        fm.addAttachedFile('src/b.ts')
        flush()
        releaseRead({ content: 'body-of-a' })
        await p
        flush()
        expect(send).toHaveBeenCalledTimes(1)
        const prefix = send.mock.calls[0]?.[0]
        expect(prefix).toContain('<file path="src/a.ts">')
        expect(prefix).not.toContain('src/b.ts')
        expect(fm.attachedFiles()).toEqual(['src/b.ts'])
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
