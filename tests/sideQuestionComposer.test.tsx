// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SideQuestionTab } from '../src/components/workbench/SideQuestionTab'
import type { FffFileResult, SideQuestionEvent } from '../src/lib/ipc'

afterEach(() => cleanup())

function installMockOpenPi(files: FffFileResult[] = []) {
  const listeners: Array<(ev: SideQuestionEvent) => void> = []
  const ask = vi.fn(async () => ({ started: true }))
  const abort = vi.fn(async () => ({ aborted: true }))
  const fileSearch = vi.fn(async () => files)

  Object.defineProperty(window, 'openpi', {
    configurable: true,
    value: {
      sideQuestion: {
        ask,
        abort,
        onEvent: (cb: (ev: SideQuestionEvent) => void) => {
          listeners.push(cb)
          return () => {}
        },
      },
      fff: { fileSearch },
    },
  })

  return { ask, abort, fileSearch, listeners }
}

describe('SideQuestionTab composer design system sync', () => {
  it('renders unified composer-box with monochrome send/stop button and hint', () => {
    const { ask, abort } = installMockOpenPi()
    const { container } = render(() => (
      <SideQuestionTab
        cwd="/tmp/repo"
        pendingQuestion={null}
        onConsumePendingQuestion={vi.fn()}
        onOpenFile={vi.fn()}
      />
    ))

    const box = container.querySelector('.composer-box.side-question-box')
    expect(box).toBeTruthy()
    expect(container.querySelector('.side-question-send-btn')).toBeNull()

    const sendBtn = screen.getByRole('button', { name: 'Send side question' })
    expect(sendBtn).toBeInstanceOf(HTMLButtonElement)
    expect(sendBtn.className).toContain('composer-send-btn')
    expect(sendBtn instanceof HTMLButtonElement && sendBtn.disabled).toBe(true)

    expect(container.querySelector('.composer-hint')?.textContent).toContain('enter to send')

    const input = screen.getByLabelText('Side question input')
    expect(input).toBeInstanceOf(HTMLTextAreaElement)
    fireEvent.input(input, { target: { value: 'Explain this module' } })
    flush()
    expect(sendBtn instanceof HTMLButtonElement && sendBtn.disabled).toBe(false)

    fireEvent.click(sendBtn)
    flush()
    expect(ask).toHaveBeenCalledTimes(1)

    const stopBtn = screen.getByRole('button', { name: 'Stop side question' })
    expect(stopBtn.className).toContain('composer-stop-btn')
    fireEvent.click(stopBtn)
    expect(abort).toHaveBeenCalledTimes(1)
  })

  it('opens shared ContextPicker, attaches FileChip inside composer-box, and closes on outside click', async () => {
    const files: FffFileResult[] = [
      {
        relativePath: 'src/app.ts',
        fileName: 'app.ts',
        dir: 'src',
      },
    ]
    installMockOpenPi(files)

    const { container } = render(() => (
      <SideQuestionTab
        cwd="/tmp/repo"
        pendingQuestion={null}
        onConsumePendingQuestion={vi.fn()}
        onOpenFile={vi.fn()}
      />
    ))

    const attachBtn = screen.getByRole('button', { name: 'Attach workspace file' })
    expect(attachBtn.className).toContain('composer-add-ctx-btn')

    fireEvent.click(attachBtn)
    flush()
    expect(screen.getByLabelText('Filter files to attach')).toBeTruthy()

    await new Promise((r) => setTimeout(r, 15))
    flush()

    const fileOption = screen.getByRole('button', { name: /app\.ts/i })
    fireEvent.click(fileOption)
    flush()

    expect(screen.queryByLabelText('Filter files to attach')).toBeNull()
    expect(container.querySelector('.composer-box .ctx-chip')?.textContent).toContain('app.ts')

    fireEvent.click(screen.getByRole('button', { name: 'Remove app.ts' }))
    flush()
    expect(container.querySelector('.composer-box .ctx-chip')).toBeNull()

    // Reopen and dismiss via outside mousedown
    fireEvent.click(attachBtn)
    flush()
    expect(screen.getByLabelText('Filter files to attach')).toBeTruthy()
    fireEvent.mouseDown(document.body)
    flush()
    expect(screen.queryByLabelText('Filter files to attach')).toBeNull()
  })

  it('guards Enter submission during IME composition and Shift+Enter', () => {
    const { ask } = installMockOpenPi()
    render(() => (
      <SideQuestionTab
        cwd="/tmp/repo"
        pendingQuestion={null}
        onConsumePendingQuestion={vi.fn()}
        onOpenFile={vi.fn()}
      />
    ))

    const input = screen.getByLabelText('Side question input')
    expect(input).toBeInstanceOf(HTMLTextAreaElement)
    fireEvent.input(input, { target: { value: 'Tiếng Việt' } })
    flush()

    const composingEv = new KeyboardEvent('keydown', {
      key: 'Enter',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    })
    fireEvent(input, composingEv)
    expect(composingEv.defaultPrevented).toBe(false)

    const safariImeEv = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(safariImeEv, 'keyCode', { value: 229 })
    fireEvent(input, safariImeEv)
    expect(safariImeEv.defaultPrevented).toBe(false)

    const shiftEv = new KeyboardEvent('keydown', {
      key: 'Enter',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    fireEvent(input, shiftEv)
    expect(shiftEv.defaultPrevented).toBe(false)
    expect(ask).not.toHaveBeenCalled()

    const submitEv = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    })
    fireEvent(input, submitEv)
    flush()
    expect(submitEv.defaultPrevented).toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('ignores stale out-of-order ContextPicker fileSearch responses', async () => {
    vi.useFakeTimers()
    try {
      let resolveOld:
        | ((items: Array<{ relativePath: string; fileName: string; dir: string }>) => void)
        | undefined
      let resolveNew:
        | ((items: Array<{ relativePath: string; fileName: string; dir: string }>) => void)
        | undefined
      const fileSearch = vi.fn((query: string) => {
        if (query === '') {
          return new Promise<Array<{ relativePath: string; fileName: string; dir: string }>>(
            (r) => {
              resolveOld = r
            }
          )
        }
        return new Promise<Array<{ relativePath: string; fileName: string; dir: string }>>((r) => {
          resolveNew = r
        })
      })
      Object.defineProperty(window, 'openpi', {
        configurable: true,
        value: {
          sideQuestion: {
            onEvent: vi.fn(() => () => {}),
            ask: vi.fn(async () => undefined),
            abort: vi.fn(async () => undefined),
          },
          fff: { fileSearch },
        },
      })

      render(() => (
        <SideQuestionTab
          cwd="/tmp/repo"
          pendingQuestion={null}
          onConsumePendingQuestion={vi.fn()}
          onOpenFile={vi.fn()}
        />
      ))
      fireEvent.click(screen.getByLabelText('Attach workspace file'))
      flush()
      vi.advanceTimersByTime(10)

      const filterInput = screen.getByLabelText('Filter files to attach')
      fireEvent.input(filterInput, { target: { value: 'fresh' } })
      flush()
      vi.advanceTimersByTime(120)

      resolveNew?.([{ relativePath: 'src/fresh.ts', fileName: 'fresh.ts', dir: 'src' }])
      await Promise.resolve()
      flush()
      expect(screen.getByText('fresh.ts')).toBeTruthy()

      resolveOld?.([{ relativePath: 'src/stale.ts', fileName: 'stale.ts', dir: 'src' }])
      await Promise.resolve()
      flush()
      expect(screen.getByText('fresh.ts')).toBeTruthy()
      expect(screen.queryByText('stale.ts')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
