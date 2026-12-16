import { describe, expect, it } from 'vitest'
import { conversationIdOf, taskIdOf } from '../electron/pi/durable/ids'
import { projectSubagents } from '../electron/pi/durable/viewSubagentProjection'
import type { OpenPiConversationEntry, OpenPiSubagentNode } from '../src/lib/ipc'
import {
  capitalizeSubagentName,
  subagentDisplayName,
  subagentTooltip,
  summarizeSubagentTask,
} from '../src/lib/subagentDisplay'

describe('projectSubagents reconciliation and legacy compatibility', () => {
  it('reconciles stale running foreground runs absent from TaskGraph to aborted, projects title, and supports legacy subagent_run entries', () => {
    const entries: OpenPiConversationEntry[] = [
      {
        id: 10,
        kind: 'pi.assistant',
        timestamp: 1_000,
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'legacy-1',
            name: 'subagent_run',
            arguments: {
              title: 'Legacy Transcript Scout',
              preset: 'scout',
              task: 'Check legacy transcript',
            },
          },
        ],
      },
      {
        id: 11,
        kind: 'pi.toolResult',
        timestamp: 2_000,
        role: 'toolResult',
        toolCallId: 'legacy-1',
        toolName: 'subagent_run',
        content: 'done',
        details: { conversationId: 888 },
      },
    ]

    const projected = projectSubagents(
      1,
      { tasks: {} },
      {
        agents: {},
        foregroundRuns: {
          '55': {
            taskId: taskIdOf(55),
            conversationId: conversationIdOf(777),
            title: 'PR Diff Reviewer',
            preset: 'reviewer',
            taskPreview: 'Aborted mid-run',
            status: 'running',
            startedAt: 1_500,
          },
        },
      },
      entries
    )

    const ghost = projected.find((n) => n.childConversationIds[0] === 777)
    expect(ghost?.status).toBe('aborted')
    expect(ghost?.title).toBe('PR Diff Reviewer')
    expect(ghost?.preset).toBe('reviewer')

    const legacy = projected.find((n) => n.childConversationIds[0] === 888)
    expect(legacy?.status).toBe('completed')
    expect(legacy?.title).toBe('Legacy Transcript Scout')
    expect(legacy?.preset).toBe('scout')
    expect(legacy?.taskPreview).toBe('Check legacy transcript')
  })

  it('capitalizes subagent display names while preserving acronyms and path tokens, prioritizing title > name > taskPreview > preset', () => {
    expect(capitalizeSubagentName('explore')).toBe('Explore')
    expect(capitalizeSubagentName('codebase_mapper')).toBe('Codebase Mapper')
    expect(capitalizeSubagentName('safety-review circuit-breaker advisor')).toBe(
      'Safety-Review Circuit-Breaker Advisor'
    )
    expect(capitalizeSubagentName('inspect src/foo-bar/sample.ts CSS PR')).toBe(
      'Inspect src/foo-bar/sample.ts CSS PR'
    )

    const base: OpenPiSubagentNode = {
      taskId: 1,
      kind: 'openpi.subagent.foreground',
      conversationId: 1,
      childConversationIds: [10],
      status: 'completed',
      background: false,
      abortRequested: false,
      preset: 'explore',
    }
    expect(subagentDisplayName(base)).toBe('Explore')
    expect(subagentDisplayName({ ...base, taskPreview: 'audit src/sub-panel.ts' })).toBe(
      'Audit src/sub-panel.ts'
    )
    expect(
      subagentDisplayName({ ...base, name: 'code_watcher', taskPreview: 'audit src/sub-panel.ts' })
    ).toBe('Code Watcher')
    expect(
      subagentDisplayName({
        ...base,
        title: 'overlays CSS explorer',
        name: 'code_watcher',
        taskPreview: 'audit src/sub-panel.ts',
      })
    ).toBe('Overlays CSS Explorer')
    expect(subagentTooltip({ ...base, taskPreview: 'audit src/sub-panel.ts' })).toBe(
      'Explore · audit src/sub-panel.ts'
    )
  })

  it('distills verbose legacy taskPreview prompts into concise Antigravity-style titles without mutating explicit titles', () => {
    const base: OpenPiSubagentNode = {
      taskId: 1,
      kind: 'openpi.subagent.foreground',
      conversationId: 1,
      childConversationIds: [10],
      status: 'completed',
      background: false,
      abortRequested: false,
      preset: 'explore',
    }
    expect(
      subagentDisplayName({
        ...base,
        taskPreview:
          'Read-only repo mapping of /Users/admin/dev/projects/openpi (Electron + SolidJS)',
      })
    ).toBe('Repo Mapping')
    expect(
      subagentDisplayName({
        ...base,
        preset: 'scout',
        taskPreview: 'External research, cite every claim with URL. Topic: "Antigravity"',
      })
    ).toBe('External Research')
    expect(
      subagentDisplayName({
        ...base,
        taskPreview: 'Audit electron/pi/durable/viewSubagentProjection.ts for stale runs',
      })
    ).toBe('Audit viewSubagentProjection.ts')
    expect(
      subagentDisplayName({
        ...base,
        taskPreview: '/Users/admin/dev/projects/openpi',
      })
    ).toBe('Explore')
    expect(summarizeSubagentTask('/Users/admin/dev/projects/openpi')).toBeUndefined()
    expect(
      subagentDisplayName({
        ...base,
        title: 'PR #368 Greptile P2 Fix Reviewer',
        taskPreview: 'Read-only repo mapping of /Users/admin/dev/projects/openpi',
      })
    ).toBe('PR #368 Greptile P2 Fix Reviewer')
    expect(
      subagentDisplayName({
        ...base,
        taskPreview: 'Audit subagent_spawn and subagent_message',
      })
    ).toBe('Audit subagent_spawn')
    expect(
      subagentDisplayName({
        ...base,
        taskPreview: 'Fix MAX_FOREGROUND_RUNS limit',
      })
    ).toBe('Fix MAX_FOREGROUND_RUNS Limit')
    expect(
      subagentDisplayName({
        ...base,
        taskPreview: '1. Audit the API',
      })
    ).toBe('Audit The API')
    expect(capitalizeSubagentName('_internal')).toBe('Internal')
    expect(capitalizeSubagentName('---')).toBe('---')
    expect(
      subagentDisplayName({ ...base, title: '   ', taskPreview: 'Inspect overlays CSS' })
    ).toBe('Inspect Overlays CSS')
    expect(subagentDisplayName({ ...base, taskPreview: '_first_ _second_ check' })).toBe(
      'First Second Check'
    )
  })
})
