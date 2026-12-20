// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExtensionUiOverlay } from '../src/components/ExtensionUiOverlay'
import { AskQuestionDock } from '../src/components/workbench/AskQuestionDock'
import { ConfirmGateDock } from '../src/components/workbench/ConfirmGateDock'
import { SubagentBlockedBanner } from '../src/components/workbench/SubagentBlockedBanner'
import {
  isDockedConfirmGate,
  resetExtensionUiStore,
  resolveDockedConfirmConversationId,
} from '../src/lib/extensionUiStore'
import type { ExtensionUiRequest } from '../src/lib/extensionUiTypes'
import type { OpenPiSubagentNode, SessionEvent } from '../src/lib/ipc'
import { OPEN_DIALOG_SELECTOR, overlaysOpen } from '../src/lib/overlayState'

function stubOpenPi() {
  let onRequest: ((req: ExtensionUiRequest) => void) | undefined
  let onEvent: ((ev: SessionEvent) => void) | undefined
  const resolveExtensionUi = vi.fn(async () => undefined)
  Object.defineProperty(window, 'openpi', {
    configurable: true,
    value: {
      onExtensionUiRequest: (cb: (req: ExtensionUiRequest) => void) => {
        onRequest = cb
        return () => {
          onRequest = undefined
        }
      },
      onSessionEvent: (cb: (ev: SessionEvent) => void) => {
        onEvent = cb
        return () => {
          onEvent = undefined
        }
      },
      resolveExtensionUi,
    },
  })
  return {
    emitRequest: (req: ExtensionUiRequest) => onRequest?.(req),
    emitEvent: (ev: SessionEvent) => onEvent?.(ev),
    resolveExtensionUi,
  }
}

const subagentNode: OpenPiSubagentNode = {
  conversationId: 1,
  taskId: 42,
  kind: 'subagent',
  name: 'reviewer',
  preset: 'reviewer',
  status: 'running',
  background: true,
  abortRequested: false,
  childConversationIds: [7],
  startedAt: 1000,
}

afterEach(() => {
  cleanup()
  resetExtensionUiStore()
})

describe('confirm gate partition helpers', () => {
  it('resolves null when hidden or side panel expanded and matches only matching confirm gates', () => {
    expect(resolveDockedConfirmConversationId(null, false, false)).toBeNull()
    expect(resolveDockedConfirmConversationId(1, false, true)).toBe(1)
    expect(resolveDockedConfirmConversationId(1, true, false)).toBe(1)
    expect(resolveDockedConfirmConversationId(1, true, true)).toBeNull()

    const activeConfirm: ExtensionUiRequest = {
      id: 'gate:1:c1',
      method: 'confirm',
      title: 'Allow bash?',
      context: { conversationId: 1 },
    }
    const noContextConfirm: ExtensionUiRequest = {
      id: 'gate:0:c0',
      method: 'confirm',
      title: 'Allow global?',
    }
    const selectPrompt: ExtensionUiRequest = {
      id: 'gate:1:s1',
      method: 'select',
      title: 'Pick one',
      options: ['A', 'B'],
      context: { conversationId: 1 },
    }

    expect(isDockedConfirmGate(activeConfirm, 1)).toBe(true)
    expect(isDockedConfirmGate(activeConfirm, 2)).toBe(false)
    expect(isDockedConfirmGate(activeConfirm, null)).toBe(false)
    expect(isDockedConfirmGate(noContextConfirm, 1)).toBe(false)
    expect(isDockedConfirmGate(selectPrompt, 1)).toBe(false)
  })
})

describe('ConfirmGateDock 3-way disjoint partition', () => {
  it('docks active confirm above composer, hands off on sidePanelExpanded/Homescreen, and keeps modal fallback disjoint', () => {
    const bridge = stubOpenPi()
    const [activeRoot, setActiveRoot] = createSignal<number | null>(1)
    const [sideOpen, setSideOpen] = createSignal(false)
    const [sideExpanded, setSideExpanded] = createSignal(false)
    const dockedId = () =>
      resolveDockedConfirmConversationId(activeRoot(), sideOpen(), sideExpanded())

    const { container } = render(() => (
      <>
        <ExtensionUiOverlay
          activeRootConversationId={activeRoot()}
          dockedConfirmConversationId={dockedId()}
        />
        <SubagentBlockedBanner
          activeRootConversationId={activeRoot()}
          subagents={[subagentNode]}
          onOpenSubagent={vi.fn()}
        />
        <AskQuestionDock activeConversationId={activeRoot()} />
        <ConfirmGateDock activeConversationId={dockedId()} />
      </>
    ))
    flush()

    const activeGate: ExtensionUiRequest = {
      id: 'gate:1:c1',
      method: 'confirm',
      title: 'Allow shell command during Plan mode?',
      message: 'git status --short',
      context: { conversationId: 1, workspaceName: 'openpi', sessionTitle: 'Main' },
    }
    bridge.emitRequest(activeGate)
    flush()

    const dock = container.querySelector('section.ask-dock-wrap[role="alertdialog"]')
    expect(dock).not.toBeNull()
    expect(dock?.getAttribute('aria-modal')).toBeNull()
    expect(dock?.querySelector('.confirm-dock-card pre.ask-modal-code')?.textContent).toBe(
      'git status --short'
    )
    expect(dock?.textContent).not.toContain('openpi · Main')
    expect(container.querySelector('.ask-modal')).toBeNull()
    expect(container.querySelector(OPEN_DIALOG_SELECTOR)).toBeNull()
    expect(overlaysOpen()).toBe(false)

    // Expanding side panel hides .main-panel-conversation -> seamless handoff to centered modal.
    setSideOpen(true)
    setSideExpanded(true)
    flush()
    expect(container.querySelector('.confirm-dock-card')).toBeNull()
    expect(container.querySelector('.ask-modal')).not.toBeNull()
    expect(container.querySelector(OPEN_DIALOG_SELECTOR)).not.toBeNull()
    expect(overlaysOpen()).toBe(true)

    // Collapsing returns the gate to the dock with zero duplicates.
    setSideExpanded(false)
    flush()
    expect(container.querySelector('.confirm-dock-card')).not.toBeNull()
    expect(container.querySelector('.ask-modal')).toBeNull()
    expect(overlaysOpen()).toBe(false)

    // Homescreen/Welcome (activeRoot === null) falls back to modal.
    setActiveRoot(null)
    flush()
    expect(container.querySelector('.confirm-dock-card')).toBeNull()
    expect(container.querySelector('.ask-modal')).not.toBeNull()
    expect(overlaysOpen()).toBe(true)
  })

  it('keeps background confirms in modal, subagent confirms in banner, and docks direct subsession confirms', () => {
    const bridge = stubOpenPi()
    const [activeRoot, setActiveRoot] = createSignal<number | null>(1)
    const dockedId = () => resolveDockedConfirmConversationId(activeRoot(), false, false)

    const { container } = render(() => (
      <>
        <ExtensionUiOverlay
          activeRootConversationId={activeRoot()}
          dockedConfirmConversationId={dockedId()}
        />
        <SubagentBlockedBanner
          activeRootConversationId={activeRoot()}
          subagents={[subagentNode]}
          onOpenSubagent={vi.fn()}
        />
        <ConfirmGateDock activeConversationId={dockedId()} />
      </>
    ))
    flush()

    bridge.emitRequest({
      id: 'gate:7:sub1',
      method: 'confirm',
      title: 'Subagent confirm',
      context: { conversationId: 7, rootConversationId: 1, subagentName: '#7' },
    })
    bridge.emitRequest({
      id: 'gate:99:bg1',
      method: 'confirm',
      title: 'Background confirm',
      context: { conversationId: 99, workspaceName: 'other', sessionTitle: 'BG' },
    })
    flush()

    expect(container.querySelector('.confirm-dock-card')).toBeNull()
    expect(container.querySelector('.subagent-blocked-banner')).not.toBeNull()
    expect(container.querySelector('.ask-modal-title')?.textContent).toBe('Background confirm')
    expect(container.querySelector('.ask-modal-context')?.textContent).toBe('other · BG')

    // Direct subsession view (activeRoot === 7) docks conversationId 7 without banner duplication.
    setActiveRoot(7)
    flush()
    expect(container.querySelector('.subagent-blocked-banner')).toBeNull()
    expect(container.querySelector('.confirm-dock-title')?.textContent).toBe('Subagent confirm')
    expect(container.querySelector('.ask-modal-title')?.textContent).toBe('Background confirm')
  })

  it('shows +1 more queue badge, resets cleanly on confirm, and treats Escape as no-op', () => {
    const bridge = stubOpenPi()
    const { container, getByRole } = render(() => <ConfirmGateDock activeConversationId={1} />)
    flush()

    bridge.emitRequest({
      id: 'gate:1:q1',
      method: 'confirm',
      title: 'First command?',
      message: 'ls',
      context: { conversationId: 1 },
    })
    bridge.emitRequest({
      id: 'gate:1:q2',
      method: 'confirm',
      title: 'Second command?',
      message: 'pwd',
      context: { conversationId: 1 },
    })
    flush()

    expect(container.querySelector('.confirm-dock-title')?.textContent).toBe('First command?')
    expect(container.querySelector('.confirm-dock-queue-badge')?.textContent).toBe('+1 more')

    const section = container.querySelector<HTMLElement>('section.ask-dock-wrap')
    if (!section) throw new Error('expected confirm dock section')
    const escEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    const stopSpy = vi.spyOn(escEvent, 'stopPropagation')
    section.dispatchEvent(escEvent)
    expect(escEvent.defaultPrevented).toBe(true)
    expect(stopSpy).toHaveBeenCalledTimes(1)
    expect(bridge.resolveExtensionUi).not.toHaveBeenCalled()

    fireEvent.click(getByRole('button', { name: 'Yes' }))
    flush()
    expect(bridge.resolveExtensionUi).toHaveBeenCalledWith({ id: 'gate:1:q1', confirmed: true })
    expect(container.querySelector('.confirm-dock-title')?.textContent).toBe('Second command?')
    expect(container.querySelector('.confirm-dock-queue-badge')).toBeNull()
  })

  it('shows overflow review banner when command text extends below the fold and hides it at bottom', () => {
    const bridge = stubOpenPi()
    const { container, queryByRole } = render(() => <ConfirmGateDock activeConversationId={1} />)
    flush()

    bridge.emitRequest({
      id: 'gate:1:long',
      method: 'confirm',
      title: 'Allow multi-line command?',
      message: Array.from({ length: 20 }, (_, i) => `echo line-${i + 1}`).join('\n'),
      context: { conversationId: 1 },
    })
    flush()

    const pre = container.querySelector<HTMLPreElement>('pre.ask-modal-code')
    if (!pre) throw new Error('expected pre.ask-modal-code')
    Object.defineProperty(pre, 'scrollHeight', { configurable: true, value: 400 })
    Object.defineProperty(pre, 'clientHeight', { configurable: true, value: 160 })
    Object.defineProperty(pre, 'scrollTop', { configurable: true, writable: true, value: 0 })
    fireEvent.scroll(pre)
    flush()

    const banner = queryByRole('button', { name: /More content below/i })
    expect(banner).not.toBeNull()
    if (banner) fireEvent.click(banner)
    expect(pre.scrollTop).toBe(400)
    fireEvent.scroll(pre)
    flush()
    expect(queryByRole('button', { name: /More content below/i })).toBeNull()
  })
})
