// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelPicker } from '../src/components/composer/ModelPicker'
import { Sidebar } from '../src/components/sidebar/Sidebar'
import { TopBar } from '../src/components/TopBar'
import { AppRail } from '../src/components/workbench/AppRail'
import { createComposerFocusController } from '../src/hooks/session/composerFocus'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import type { ModelInfo, SessionListItem } from '../src/lib/ipc'

vi.mock('../src/hooks/useSessionActivity', () => ({
  useSessionActivity: () => () => [],
}))

vi.mock('../src/components/sidebar/NotificationInbox', () => ({
  NotificationInbox: (props: { placement?: string }) => (
    <button type="button" aria-label="Inbox" data-placement={props.placement} />
  ),
}))

const noop = () => undefined
const asyncNoop = async () => undefined
const THINKING_MODEL: ModelInfo = {
  id: 'claude-opus-5-5',
  provider: 'anthropic',
  name: 'Claude Opus 5.5',
  reasoning: true,
  contextWindow: 200000,
  thinkingLevels: ['off', 'low', 'medium', 'high'],
}
const PLAIN_MODEL: ModelInfo = {
  id: 'plain-fast',
  provider: 'local',
  name: 'Plain Fast',
  reasoning: false,
  contextWindow: 128000,
}

function setWindowWidth(value: number) {
  Object.defineProperty(window, 'innerWidth', { value, configurable: true })
}

function makeSession(path: string, title: string): SessionListItem {
  const base = { path, id: path, cwd: '/ws/openpi', workspacePath: '/ws/openpi' }
  const meta = { workspaceName: 'openpi', title, firstMessage: title, parentSessionPath: null }
  const dates = { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z' }
  const tokens = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  const counts = { messageCount: 1, cost: 0, entryCount: 1, branchCount: 0 }
  return { ...base, ...meta, ...dates, ...tokens, ...counts, lastModel: '', active: false }
}

function renderSidebar(overrides: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  Object.assign(window, {
    openpi: { getPref: async () => null, setPref: asyncNoop, markAllActivityViewed: asyncNoop },
  })
  const ws = { path: '/ws/openpi', displayName: 'openpi', lastOpenedAt: null, sessionCount: 1 }
  const archive = {
    archivedSessions: createSignal([])[0],
    loadArchivedSessions: asyncNoop,
    handleUnarchiveSession: asyncNoop,
    handleDeleteArchivedSession: asyncNoop,
  }
  const props = {
    sessions: [makeSession('durable://1', 'Alpha')],
    workspaces: [ws],
    activeSessionPath: 'durable://1',
    pinnedSessions: new Set<string>(),
    width: 260,
    collapsed: false,
    onResize: vi.fn(),
    onResizeEnd: vi.fn(),
    onSelectSession: vi.fn(),
    onNewSession: vi.fn(),
    onNewWorktreeSession: vi.fn(),
    onPinSession: vi.fn(),
    onArchiveSession: vi.fn(),
    onRenameSession: vi.fn(),
    onDeleteSession: vi.fn(),
    onClose: vi.fn(),
    archive,
    ...overrides,
  }
  return { props, ...render(() => <Sidebar {...props} />) }
}

afterEach(() => {
  cleanup()
  resetRuntimeCapabilities()
  delete window.openpiAttach
  setWindowWidth(1280)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('TopBar web-browser attribute', () => {
  const renderTopBar = () =>
    render(() => (
      <TopBar
        sessionName="s"
        onRenameSession={noop}
        sessionTabs={[]}
        activeSurface={{ type: 'home' }}
        onSelectHome={noop}
        onSelectSession={noop}
        onCloseTab={noop}
        onNewSession={noop}
      />
    ))

  it('sets data-web-browser only for non-attach web browsers while keeping .topbar-left-zone', () => {
    setRuntimeCapabilities({ isWebMode: true })
    const web = renderTopBar()
    expect(web.container.querySelector('.topbar')?.getAttribute('data-web-browser')).toBe('true')
    expect(web.container.querySelector('.topbar-left-zone')).toBeTruthy()
    expect(web.container.querySelectorAll('.topbar-left-zone button')).toHaveLength(0)
    web.unmount()

    window.openpiAttach = {
      isLocalSocket: true,
      loadToken: async () => null,
      saveToken: asyncNoop,
      clearToken: asyncNoop,
    }
    const attach = renderTopBar()
    expect(attach.container.querySelector('.topbar')?.getAttribute('data-web-browser')).toBeNull()
    attach.unmount()

    delete window.openpiAttach
    setRuntimeCapabilities({ isWebMode: false })
    const desktop = renderTopBar()
    expect(desktop.container.querySelector('.topbar')?.getAttribute('data-web-browser')).toBeNull()
  })
})

describe('Sidebar mobile drawer interactions', () => {
  it('closes via backdrop click and Escape only on <= 768px viewports without racing ViewMenu', () => {
    setWindowWidth(390)
    const { container, props } = renderSidebar()
    const backdrop = container.querySelector('.sidebar-backdrop')
    expect(backdrop).toBeTruthy()
    fireEvent.click(backdrop as Element)
    expect(props.onClose).toHaveBeenCalledTimes(1)

    const popover = document.createElement('div')
    popover.className = 'view-menu-popover'
    document.body.appendChild(popover)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(props.onClose).toHaveBeenCalledTimes(1)
    popover.remove()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(props.onClose).toHaveBeenCalledTimes(2)

    setWindowWidth(1024)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(props.onClose).toHaveBeenCalledTimes(2)
  })

  it('auto-closes on New session and session selection at 768px but not at 1024px', () => {
    setWindowWidth(768)
    const mobile = renderSidebar()
    fireEvent.click(mobile.getByRole('button', { name: 'New session' }))
    expect(mobile.props.onNewSession).toHaveBeenCalledTimes(1)
    expect(mobile.props.onClose).toHaveBeenCalledTimes(1)

    fireEvent.click(mobile.getByText('Alpha'))
    expect(mobile.props.onSelectSession).toHaveBeenCalledWith('durable://1')
    expect(mobile.props.onClose).toHaveBeenCalledTimes(2)
    mobile.unmount()

    setWindowWidth(1024)
    const desktop = renderSidebar()
    fireEvent.click(desktop.getByRole('button', { name: 'New session' }))
    fireEvent.click(desktop.getByText('Alpha'))
    expect(desktop.props.onClose).not.toHaveBeenCalled()
  })
})

function stubMatchMedia(
  getMatches: () => boolean,
  listeners?: Set<(e: MediaQueryListEvent) => void>
) {
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return getMatches()
    },
    media: '',
    addEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => listeners?.add(cb),
    removeEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => listeners?.delete(cb),
  }))
}

describe('AppRail mobile inbox placement', () => {
  it('switches Inbox placement between top and right-start on matchMedia changes', () => {
    const listeners = new Set<(e: MediaQueryListEvent) => void>()
    stubMatchMedia(() => true, listeners)
    const { unmount } = render(() => (
      <AppRail
        sessionsOpen={false}
        attentionCount={0}
        onToggleSessions={noop}
        onOpenSearch={noop}
        onSelectSession={noop}
        onOpenSettings={noop}
      />
    ))
    const inbox = screen.getByLabelText('Inbox')
    expect(inbox.getAttribute('data-placement')).toBe('top')
    for (const cb of listeners) cb({ matches: false } as MediaQueryListEvent)
    flush()
    expect(inbox.getAttribute('data-placement')).toBe('right-start')
    unmount()
    expect(listeners.size).toBe(0)
  })
})

describe('ModelPicker MobileThinkingChips', () => {
  const renderPicker = (overrides: Partial<Parameters<typeof ModelPicker>[0]> = {}) => {
    const props: Parameters<typeof ModelPicker>[0] = {
      modelOpen: true,
      modelSearch: '',
      currentModel: THINKING_MODEL,
      thinkingLevel: 'medium',
      filteredModels: () => [THINKING_MODEL, PLAIN_MODEL],
      onToggle: vi.fn(),
      onSearchChange: vi.fn(),
      onSelectModel: vi.fn(),
      onThinkingLevel: vi.fn(),
      onConnectProvider: vi.fn(),
      onManageModels: vi.fn(),
      onClose: vi.fn(),
      wrapperRef: () => undefined,
      ...overrides,
    }
    return { props, ...render(() => <ModelPicker {...props} />) }
  }

  it('renders chips for plain multi-level models on mobile/touch, emits selection, and hides on desktop, orchestrator, or single-level models', () => {
    let matches = false
    stubMatchMedia(() => matches)

    const desktop = renderPicker()
    expect(screen.queryByRole('group', { name: 'Thinking level' })).toBeNull()
    desktop.unmount()

    matches = true
    const first = renderPicker()
    const group = screen.getByRole('group', { name: 'Thinking level' })
    expect(group.querySelector('button[aria-pressed="true"]')?.textContent).toBe('Medium')
    fireEvent.click(screen.getByRole('button', { name: 'High' }))
    expect(first.props.onThinkingLevel).toHaveBeenCalledWith('high')
    expect(first.props.onClose).toHaveBeenCalledTimes(1)
    first.unmount()

    const slot = { provider: 'anthropic', modelId: 'claude-opus-5-5', thinkingLevel: 'medium' }
    const orch = renderPicker({
      orchestrator: {
        enabled: true,
        phase: 'plan',
        direct: false,
        planner: slot,
        executor: slot,
        reviewCadence: 1,
      },
    })
    expect(screen.queryByRole('group', { name: 'Thinking level' })).toBeNull()
    orch.unmount()

    renderPicker({ currentModel: PLAIN_MODEL, thinkingLevel: 'off' })
    expect(screen.queryByRole('group', { name: 'Thinking level' })).toBeNull()
  })
})

describe('createComposerFocusController coarse pointer guard', () => {
  it('skips auto-focus on coarse pointers and focuses normally on fine pointers', () => {
    let coarse = true
    stubMatchMedia(() => coarse)
    const ta = document.createElement('textarea')
    document.body.appendChild(ta)
    let ref: HTMLTextAreaElement | undefined
    const ctrl = createComposerFocusController(
      () => ref,
      (el) => {
        ref = el
      }
    )
    ctrl.setTextareaRef(ta)
    ctrl.focusComposer()
    expect(document.activeElement).not.toBe(ta)
    coarse = false
    ctrl.focusComposer()
    expect(document.activeElement).toBe(ta)
    ta.remove()
  })
})
