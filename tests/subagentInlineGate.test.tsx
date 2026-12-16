// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExtensionUiOverlay } from '../src/components/ExtensionUiOverlay'
import { SubagentBlockedBanner } from '../src/components/workbench/SubagentBlockedBanner'
import { SubagentInlineGateCard } from '../src/components/workbench/SubagentInlineGateCard'
import { SubagentInspectorRail } from '../src/components/workbench/SubagentInspectorRail'
import { SubagentInspectorTab } from '../src/components/workbench/SubagentInspectorTab'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import { resetExtensionUiStore } from '../src/lib/extensionUiStore'
import type { ExtensionUiRequest } from '../src/lib/extensionUiTypes'
import type { OpenPiSubagentNode, SessionEvent } from '../src/lib/ipc'
import { overlaysOpen } from '../src/lib/overlayState'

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
      subscribeConversationView: vi.fn(async () => ({
        version: 1,
        conversationId: 7,
        sessionPath: 'durable://7',
        sessionName: 'reviewer',
        isStreaming: true,
        entries: [],
        hasMoreBefore: false,
      })),
      unsubscribeConversationView: vi.fn(async () => undefined),
      onConversationViewPatch: () => () => undefined,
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

const subagentConfirmGate: Extract<ExtensionUiRequest, { method: 'confirm' }> = {
  id: 'gate:7:1:policy:c1',
  method: 'confirm',
  title: 'Allow shell command?',
  message: 'rm -rf /tmp/demo-artifact',
  rememberOptions: [
    { scope: 'conversation', label: 'Allow for conversation' },
    { scope: 'always', label: 'Always allow' },
  ],
  context: {
    conversationId: 7,
    rootConversationId: 1,
    workspaceName: 'openpi',
    sessionTitle: 'Main',
    subagentName: '#7',
  },
}

afterEach(() => {
  cleanup()
  resetExtensionUiStore()
})

describe('PR A2: Subagent Blocked / Needs Attention Inline Gate UI', () => {
  it('renders subagent gate in modal when on Homescreen/Welcome (null) and switches inline when root activates', () => {
    const bridge = stubOpenPi()
    const [activeRoot, setActiveRoot] = createSignal<number | null>(null)
    const { container } = render(() => (
      <ExtensionUiOverlay activeRootConversationId={activeRoot()} />
    ))
    flush()

    bridge.emitRequest(subagentConfirmGate)
    flush()
    expect(container.querySelector('.ask-modal')).toBeTruthy()
    expect(overlaysOpen()).toBe(true)

    setActiveRoot(1)
    flush()
    expect(container.querySelector('.ask-modal')).toBeNull()
    expect(overlaysOpen()).toBe(false)
  })

  it('enforces strict disjoint partition across root switch even with stale side-panel tab open', () => {
    const bridge = stubOpenPi()
    const [activeRoot, setActiveRoot] = createSignal<number | null>(1)
    const onOpenSubagent = vi.fn()
    const { container, getByText } = render(() => (
      <>
        <ExtensionUiOverlay activeRootConversationId={activeRoot()} />
        <SubagentBlockedBanner
          activeRootConversationId={activeRoot()}
          subagents={[subagentNode]}
          onOpenSubagent={onOpenSubagent}
        />
        <SubagentInspectorTab
          childConversationId={7}
          activeParentConversationId={activeRoot()}
          subagents={[subagentNode]}
          displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
          railOpen
          onSelectSubagent={onOpenSubagent}
          onOpenFile={vi.fn()}
        />
      </>
    ))
    flush()

    bridge.emitRequest(subagentConfirmGate)
    flush()
    expect(container.querySelector('.ask-modal')).toBeNull()
    expect(getByText('1 subagent blocked')).toBeTruthy()
    expect(container.querySelector('.subagent-gate-card')).toBeTruthy()
    expect(container.querySelector('.subagent-gate-message')?.textContent).toContain(
      'rm -rf /tmp/demo-artifact'
    )

    // Switch to Root 2 while stale tab for child 7 remains mounted -> modal opens, inline card hides.
    setActiveRoot(2)
    flush()
    expect(container.querySelector('.ask-modal')).toBeTruthy()
    expect(container.querySelector('.subagent-gate-card')).toBeNull()
    expect(container.querySelector('.subagent-blocked-banner')).toBeNull()
  })

  it('resolves non-suppressed FIFO item by id when head of raw queue is an inline subagent gate', () => {
    const bridge = stubOpenPi()
    const mainGate: ExtensionUiRequest = {
      id: 'gate:1:2:policy:m1',
      method: 'confirm',
      title: 'Allow main command?',
      message: 'echo main',
      context: { conversationId: 1 },
    }
    const { container } = render(() => <ExtensionUiOverlay activeRootConversationId={1} />)
    flush()

    bridge.emitRequest(subagentConfirmGate)
    bridge.emitRequest(mainGate)
    flush()

    const title = container.querySelector('.ask-modal-title')
    expect(title?.textContent).toBe('Allow main command?')
    const yesBtn = Array.from(container.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === 'Yes'
    )
    if (!yesBtn) throw new Error('expected Yes button')
    fireEvent.click(yesBtn)
    expect(bridge.resolveExtensionUi).toHaveBeenCalledWith({
      id: 'gate:1:2:policy:m1',
      confirmed: true,
    })
  })

  it('has no blind Approve in rail, allows fail-closed Deny, propagates rememberScope, and clears on ui_prompt_end', () => {
    const bridge = stubOpenPi()
    const onSelect = vi.fn()
    const onDeny = vi.fn()
    const { container: railContainer } = render(() => (
      <SubagentInspectorRail
        childConversationId={99}
        working={[]}
        completed={[]}
        subagents={[subagentNode]}
        blockedGates={[subagentConfirmGate]}
        onSelectSubagent={onSelect}
        onDenyGate={onDeny}
      />
    ))
    const railButtons = Array.from(railContainer.querySelectorAll('button')).map((b) =>
      b.textContent?.trim()
    )
    expect(railButtons).not.toContain('Approve')
    expect(railButtons).toContain('Review')
    expect(railButtons).toContain('Deny')

    const denyBtn = Array.from(railContainer.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Deny'
    )
    if (!denyBtn) throw new Error('expected Deny button in rail')
    fireEvent.click(denyBtn)
    expect(onDeny).toHaveBeenCalledWith('gate:7:1:policy:c1')

    const onConfirm = vi.fn()
    const { container: cardContainer } = render(() => (
      <SubagentInlineGateCard
        request={subagentConfirmGate}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    ))
    const allowConv = Array.from(cardContainer.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Allow for conversation'
    )
    if (!allowConv) throw new Error('expected Allow for conversation button')
    fireEvent.click(allowConv)
    expect(onConfirm).toHaveBeenCalledWith(true, 'conversation')

    // Remote / PWA ui_prompt_end clears banner & inline state simultaneously.
    const { container: liveContainer } = render(() => (
      <SubagentBlockedBanner
        activeRootConversationId={1}
        subagents={[subagentNode]}
        onOpenSubagent={vi.fn()}
      />
    ))
    flush()
    bridge.emitRequest(subagentConfirmGate)
    flush()
    expect(liveContainer.querySelector('.subagent-blocked-banner')).toBeTruthy()
    bridge.emitEvent({
      type: 'ui_prompt_end',
      id: subagentConfirmGate.id,
      kind: 'confirm',
      title: subagentConfirmGate.title,
    })
    flush()
    expect(liveContainer.querySelector('.subagent-blocked-banner')).toBeNull()
  })

  it('keeps non-confirm subagent gates (preapply_review) in the global modal', () => {
    const bridge = stubOpenPi()
    const preapplyGate: ExtensionUiRequest = {
      id: 'gate:7:3:preapply:p1',
      method: 'preapply_review',
      title: 'Review edit',
      review: {
        path: 'src/app.ts',
        summary: '1 hunk',
        hunks: [{ diff: '-a\n+b', added: 1, removed: 1 }],
      },
      context: { conversationId: 7, rootConversationId: 1, subagentName: '#7' },
    }
    const { container } = render(() => <ExtensionUiOverlay activeRootConversationId={1} />)
    flush()
    bridge.emitRequest(preapplyGate)
    flush()
    expect(container.querySelector('.ask-modal')).toBeTruthy()
  })

  it('excludes active subagent in expanded-panel compact banner while surfacing sibling blocked subagents', () => {
    const bridge = stubOpenPi()
    const onOpen = vi.fn()
    const siblingGate: Extract<ExtensionUiRequest, { method: 'confirm' }> = {
      ...subagentConfirmGate,
      id: 'gate:8:2:policy:c2',
      context: { conversationId: 8, rootConversationId: 1, subagentName: '#8' },
    }
    const { container } = render(() => (
      <SubagentBlockedBanner
        activeRootConversationId={1}
        subagents={[subagentNode]}
        excludeChildConversationId={7}
        compact
        onOpenSubagent={onOpen}
      />
    ))
    flush()
    bridge.emitRequest(subagentConfirmGate)
    flush()
    expect(container.querySelector('.subagent-blocked-banner')).toBeNull()

    bridge.emitRequest(siblingGate)
    flush()
    const btn = container.querySelector<HTMLButtonElement>('.subagent-blocked-banner')
    expect(btn).toBeTruthy()
    if (!btn) throw new Error('expected compact banner button')
    fireEvent.click(btn)
    expect(onOpen).toHaveBeenCalledWith(8)
  })
})
