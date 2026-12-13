import { fireEvent, render } from '@solidjs/testing-library'
import { describe, expect, it, vi } from 'vitest'
import { SessionActivityDot } from '../src/components/sidebar/SessionActivityDot'
import { SessionList } from '../src/components/sidebar/SessionList'
import { SidebarRail } from '../src/components/sidebar/SidebarRail'
import type { ActivityEntry, ActivityStatus, SessionListItem } from '../src/lib/ipc'
import { formatRemoteWorkspaceKey } from '../src/lib/workspaceLocation'

let seq = 0
function session(partial: Partial<SessionListItem> = {}): SessionListItem {
  seq += 1
  return {
    path: `/s/${seq}.jsonl`,
    id: `id${seq}`,
    cwd: '/ws/a',
    workspacePath: '/ws/a',
    workspaceName: 'alpha',
    title: `Session ${seq}`,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: new Date().toISOString(),
    messageCount: 1,
    firstMessage: '',
    parentSessionPath: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0,
    entryCount: 1,
    branchCount: 0,
    lastModel: '',
    active: false,
    ...partial,
  }
}

let activitySeq = 0
function activity(
  sessionPath: string,
  status: ActivityStatus,
  since = 0,
  extra: Partial<ActivityEntry> = {}
): ActivityEntry {
  activitySeq += 1
  return {
    sessionPath,
    conversationId: activitySeq,
    title: sessionPath,
    status,
    since,
    ...extra,
  }
}

function renderList(overrides: Partial<Parameters<typeof SessionList>[0]> = {}) {
  const props = {
    sessions: [],
    activity: [],
    workspaces: [],
    activeSessionPath: null,
    pinnedSessions: new Set<string>(),
    onSelectSession: vi.fn(),
    onPinSession: vi.fn(),
    onArchiveSession: vi.fn(),
    onRenameSession: vi.fn(),
    onDeleteSession: vi.fn(),
    ...overrides,
  }
  return render(() => <SessionList {...props} />)
}

describe('sidebar activity sections and dots', () => {
  it('renders Needs attention first without duplicating a pinned row', () => {
    const attention = session({ path: '/attention.jsonl', title: 'attention thread' })
    const pinned = session({ path: '/pinned.jsonl', title: 'pinned thread' })
    const recent = session({ path: '/recent.jsonl', title: 'recent thread' })
    const { container } = renderList({
      sessions: [attention, pinned, recent],
      activity: [activity('/attention.jsonl', 'needs_input')],
      pinnedSessions: new Set(['/attention.jsonl', '/pinned.jsonl']),
    })

    const sections = container.querySelectorAll('.sidebar-section')
    expect(sections[0]?.getAttribute('aria-label')).toBe('Needs attention')
    expect(sections[0]?.textContent).toContain('attention thread')
    expect(sections[1]?.getAttribute('aria-label')).toBe('Pinned (1)')
    const attentionTitles = [...container.querySelectorAll('.sidebar-session-title')].filter(
      (el) => el.textContent === 'attention thread'
    )
    expect(attentionTitles).toHaveLength(1)
    expect(container.querySelector('.sidebar-sr-only')?.textContent).toBe('Agent needs input')
  })

  it('renders a cross-workspace attention row with a workspace hint and opens it on click', () => {
    const listed = session({ path: 'durable://1', title: 'local thread' })
    const onSelectSession = vi.fn()
    const { container } = renderList({
      sessions: [listed],
      activity: [
        activity('durable://9', 'error', Date.now(), {
          title: 'foreign thread',
          workspaceLabel: 'other-project',
        }),
      ],
      onSelectSession,
    })

    const section = container.querySelector('.sidebar-section[aria-label="Needs attention"]')
    expect(section?.textContent).toContain('foreign thread')
    const hint = section?.querySelector('.sidebar-session-workspace')
    expect(hint?.textContent).toBe('other-project')
    // Listed rows in the current workspace carry no hint.
    const rows = container.querySelectorAll('.sidebar-session-workspace')
    expect(rows).toHaveLength(1)

    const openButton = section?.querySelector<HTMLButtonElement>('.sidebar-session-open')
    expect(openButton).toBeTruthy()
    openButton?.click()
    expect(onSelectSession).toHaveBeenCalledWith('durable://9')
  })

  it('renders a target-qualified workspace hint and SSH chip for a remote synthesized row', () => {
    const remotePath = formatRemoteWorkspaceKey('opaque-target-id', '/srv/app')
    const { container } = renderList({
      sessions: [session({ path: 'durable://1', title: 'local thread' })],
      workspaces: [
        { path: remotePath, displayName: 'prod-box:app', lastOpenedAt: null, sessionCount: 1 },
      ],
      activity: [
        activity('durable://9', 'error', Date.now(), {
          title: 'remote thread',
          workspacePath: remotePath,
        }),
      ],
    })

    const section = container.querySelector('.sidebar-section[aria-label="Needs attention"]')
    expect(section?.querySelector('.sidebar-session-workspace')?.textContent).toBe('prod-box:app')
    expect(section?.querySelector('.sidebar-session-ssh')?.textContent).toBe('SSH')
  })

  it('renders no workspace hint for a listed attention row', () => {
    const listed = session({ path: 'durable://1', title: 'local thread' })
    const { container } = renderList({
      sessions: [listed],
      activity: [activity('durable://1', 'error', Date.now())],
    })
    expect(container.querySelector('.sidebar-session-workspace')).toBeNull()
  })

  it('renders accessible dots for attention states', () => {
    const cases: { status: ActivityStatus; label: string }[] = [
      { status: 'needs_input', label: 'Agent needs input' },
      { status: 'error', label: 'Agent error' },
      { status: 'unreviewed', label: 'Agent output is unreviewed' },
    ]
    for (const testCase of cases) {
      const { container, unmount } = render(() => <SessionActivityDot status={testCase.status} />)
      const indicator = container.querySelector('.sidebar-sr-only')
      expect(indicator?.textContent).toBe(testCase.label)
      expect(container.querySelector('.sidebar-activity-dot')).toBeTruthy()
      expect(container.querySelector('.sidebar-activity-spinner')).toBeNull()
      unmount()
    }
  })

  it('renders accessible spinners for running and compacting', () => {
    const cases: { status: ActivityStatus; label: string }[] = [
      { status: 'running', label: 'Agent is running' },
      { status: 'compacting', label: 'Agent is compacting' },
    ]
    for (const testCase of cases) {
      const { container, unmount } = render(() => <SessionActivityDot status={testCase.status} />)
      const indicator = container.querySelector('.sidebar-sr-only')
      expect(indicator?.textContent).toBe(testCase.label)
      expect(container.querySelector('.sidebar-activity-spinner')).toBeTruthy()
      unmount()
    }
  })

  it('renders no status indicator for idle sessions', () => {
    const { container } = render(() => <SessionActivityDot status="idle" />)
    expect(container.querySelector('.sidebar-sr-only')).toBeNull()
  })
})

describe('SidebarRail attention badge', () => {
  const renderRail = (attentionCount: number) =>
    render(() => (
      <SidebarRail
        attentionCount={attentionCount}
        onExpand={() => undefined}
        onNewSession={() => undefined}
      />
    ))

  it('is hidden at zero', () => {
    const { container } = renderRail(0)
    expect(container.querySelector('.sidebar-rail-badge')).toBeNull()
  })

  it('shows the attention count', () => {
    const { container, getByLabelText } = renderRail(3)
    expect(container.querySelector('.sidebar-rail-badge')?.textContent).toBe('3')
    expect(getByLabelText('Expand sessions sidebar, 3 need attention')).toBeTruthy()
  })

  it('caps counts above 99', () => {
    const { container } = renderRail(120)
    expect(container.querySelector('.sidebar-rail-badge')?.textContent).toBe('99+')
  })
  it('offers a worktree session action when wired', () => {
    const onNewWorktreeSession = vi.fn()
    const { getByLabelText } = render(() => (
      <SidebarRail
        attentionCount={0}
        onExpand={() => undefined}
        onNewSession={() => undefined}
        onNewWorktreeSession={onNewWorktreeSession}
      />
    ))
    fireEvent.click(getByLabelText('New worktree session'))
    expect(onNewWorktreeSession).toHaveBeenCalledTimes(1)
  })
})
