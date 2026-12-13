import { render } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Homescreen } from '../src/components/Homescreen'
import type { SessionListItem, UsageSummary, UsageTotals } from '../src/lib/ipc'

function totals(): UsageTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    durationMs: 0,
    cost: 0,
    turnCount: 0,
    sessionCount: 0,
  }
}

function usageSummary(): UsageSummary {
  return {
    generatedAt: new Date().toISOString(),
    workspacePath: null,
    days: 30,
    lifetime: { ...totals(), activeDays: 0, longestTaskMs: null },
    today: totals(),
    last7Days: totals(),
    last30Days: totals(),
    currentStreakDays: 0,
    longestStreakDays: 0,
    peakDay: null,
    daily: [],
    models: [],
    dailyModels: [],
    previousRange: { days: 30, models: [] },
  }
}

function session(partial: Partial<SessionListItem> = {}): SessionListItem {
  return {
    path: '/s/hidden.jsonl',
    id: 'hidden',
    cwd: '/ws/a',
    workspacePath: '/ws/a',
    workspaceName: 'alpha',
    title: 'hidden session row',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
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

describe('Homescreen', () => {
  beforeEach(() => {
    const api = { getUsageSummary: vi.fn(async () => usageSummary()) }
    Object.defineProperty(window, 'openpi', { value: api, configurable: true })
  })

  afterEach(() => {
    Reflect.deleteProperty(window, 'openpi')
  })

  it('renders usage and projects without session search or rows', () => {
    const { container } = render(() => (
      <Homescreen
        sessions={[session()]}
        workspaces={[{ path: '/ws/a', displayName: 'Alpha', lastOpenedAt: null, sessionCount: 1 }]}
        selectedWorkspacePath="/ws/a"
        onOpenWorkspace={() => undefined}
        onSelectWorkspace={() => undefined}
      />
    ))

    expect(container.querySelector('.usage-card')).toBeTruthy()
    expect(container.textContent).toContain('Usage data')
    expect(container.textContent).toContain('Alpha')
    expect(container.querySelector('input[placeholder="Search sessions"]')).toBeNull()
    expect(container.querySelector('[aria-label^="Delete session"]')).toBeNull()
    expect(container.textContent).not.toContain('hidden session row')
  })
})
