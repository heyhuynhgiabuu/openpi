import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import type { EntryRecord } from '@earendil-works/pi-durable'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { openTestMultiHarness } from './helpers/openTestMultiHarness'
import {
  assistantOutputProduced,
  classifyModelFailover,
} from '../electron/pi/durable/subagentFailover'
import {
  buildSubagentPolicyBounds,
  evaluateSubagentBounds,
} from '../electron/pi/durable/subagentPolicy'
import { projectSubagents } from '../electron/pi/durable/viewSubagentProjection'

const dirs: string[] = []

function makeEnv(): { agentDir: string; workspace: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-subagent-failover-'))
  dirs.push(root)
  const agentDir = path.join(root, 'agent')
  const workspace = path.join(root, 'workspace')
  mkdirSync(path.join(agentDir, 'agents'), { recursive: true })
  mkdirSync(path.join(workspace, '.pi', 'agents'), { recursive: true })
  return { agentDir, workspace }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('subagentFailover classification & assistantOutputProduced', () => {
  it('only fails over on narrow model/provider failures and never on abort, timeout, or tool faults', () => {
    expect(classifyModelFailover({ submissionReason: 'model_error' })).toEqual({
      fallback: true,
      reason: 'model_error',
    })
    expect(classifyModelFailover({ submissionReason: 'no_model' })).toEqual({
      fallback: true,
      reason: 'no_model',
    })
    expect(classifyModelFailover({ message: 'HTTP 429 Too Many Requests' })).toEqual({
      fallback: true,
      reason: 'provider_status',
    })
    expect(classifyModelFailover({ submissionReason: 'aborted', message: 'HTTP 500' })).toEqual({
      fallback: false,
    })
    expect(classifyModelFailover({ submissionReason: 'faulted', message: 'HTTP 500' })).toEqual({
      fallback: false,
    })
    expect(classifyModelFailover({ message: 'Operation timed out locally' })).toEqual({
      fallback: false,
    })
  })

  it('detects substantive assistant output while ignoring empty/user entries', () => {
    const userOnly = [
      { id: 1, kind: 'pi.user', model: [{ role: 'user', content: 'hi' }] },
    ] as unknown as EntryRecord[]
    expect(assistantOutputProduced(userOnly)).toBe(false)

    const withToolCall = [
      {
        id: 2,
        kind: 'pi.assistant',
        model: [{ role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'read' }] }],
      },
    ] as unknown as EntryRecord[]
    expect(assistantOutputProduced(withToolCall)).toBe(true)
  })
})

describe('disallowed_tools out-of-band enforcement', () => {
  it('blocks disallowed_tools even on nested codemode calls', () => {
    const bounds = buildSubagentPolicyBounds({
      name: 'worker',
      description: 'Worker',
      instructions: '',
      scope: 'global',
      readonly: false,
      disallowedTools: ['bash'],
    })
    expect(
      evaluateSubagentBounds(
        {
          type: 'toolCall',
          id: 'c1',
          name: 'bash',
          arguments: { command: 'ls' },
          parent: { taskId: 1 as never, callId: 'p1' },
        },
        bounds
      )
    ).toEqual({
      block: 'Blocked by subagent policy: tool "bash" is disallowed for preset "worker".',
    })
    expect(
      evaluateSubagentBounds({ type: 'toolCall', id: 'c2', name: 'read', arguments: {} }, bounds)
    ).toBeUndefined()
  })
})

const SCOUT_MD =
  '---\ndescription: Scout\nreadonly: true\nmodels:\n  - broken/primary low\n  - backup/secondary high\n---\nInvestigate.\n'

function makeProviders() {
  return {
    parent: fauxProvider({
      provider: 'parent',
      models: [{ id: 'main', name: 'Main', reasoning: true }],
    }),
    broken: fauxProvider({
      provider: 'broken',
      models: [{ id: 'primary', name: 'Primary', reasoning: true }],
    }),
    backup: fauxProvider({
      provider: 'backup',
      models: [{ id: 'secondary', name: 'Secondary', reasoning: true }],
    }),
  }
}

function openScoutHarness(
  agentDir: string,
  workspace: string,
  providers: ReturnType<typeof makeProviders>
) {
  return openTestMultiHarness({
    storage: new MemoryStorage(),
    model: { provider: 'parent', modelId: 'main' },
    cwd: workspace,
    registerProviders: (models) => {
      models.setProvider(providers.parent.provider)
      models.setProvider(providers.broken.provider)
      models.setProvider(providers.backup.provider)
    },
    userAgentDir: agentDir,
    isWorkspaceTrusted: () => true,
    codemode: false,
  })
}

describe('foreground subagent durable failover & projection', () => {
  it('fails over to fallback model using continue (1 UserEntry) and surfaces fallback notice', async () => {
    const { agentDir, workspace } = makeEnv()
    writeFileSync(path.join(agentDir, 'agents', 'scout.md'), SCOUT_MD)
    const providers = makeProviders()
    const { parent, broken, backup } = providers
    let parentToolResultText = ''
    let childUserEntriesCount = 0

    parent.setResponses([
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall(
              'subagent',
              { task: 'find issue', preset: 'scout', title: 'Scout Run' },
              { id: 'c1' }
            ),
          ],
          { stopReason: 'toolUse' as const }
        ),
      (ctx) => {
        parentToolResultText = JSON.stringify(ctx)
        return fauxAssistantMessage([fauxText('done')], { stopReason: 'stop' as const })
      },
    ])
    broken.setResponses([
      () =>
        fauxAssistantMessage([], {
          stopReason: 'error' as const,
          errorMessage: 'HTTP 429 quota exceeded',
        }),
    ])
    backup.setResponses([
      (ctx) => {
        childUserEntriesCount = ctx.messages.filter((m) => m.role === 'user').length
        return fauxAssistantMessage([fauxText('backup-found-it')], { stopReason: 'stop' as const })
      },
    ])

    const { harness, conversationId } = await openScoutHarness(agentDir, workspace, providers)
    try {
      const result = await harness.prompt(conversationId, 'run scout')
      expect(result.status).toBe('done')
      expect(childUserEntriesCount).toBe(1)
      expect(parentToolResultText).toContain('backup-found-it')
      expect(parentToolResultText).toContain('fallback model backup/secondary')
    } finally {
      await harness.close()
    }
  })

  it('refuses failover once the primary model committed assistant output', async () => {
    const { agentDir, workspace } = makeEnv()
    writeFileSync(path.join(agentDir, 'agents', 'scout.md'), SCOUT_MD)
    writeFileSync(path.join(workspace, 'note.txt'), 'hello')
    const providers = makeProviders()
    const { parent, broken, backup } = providers
    let backupCalled = false
    parent.setResponses([
      () =>
        fauxAssistantMessage(
          [fauxToolCall('subagent', { task: 'read note', preset: 'scout' }, { id: 'p1' })],
          { stopReason: 'toolUse' as const }
        ),
      () => fauxAssistantMessage([fauxText('handled')], { stopReason: 'stop' as const }),
    ])
    broken.setResponses([
      () =>
        fauxAssistantMessage(
          [fauxToolCall('read', { path: path.join(workspace, 'note.txt') }, { id: 'r1' })],
          { stopReason: 'toolUse' as const }
        ),
      () =>
        fauxAssistantMessage([], {
          stopReason: 'error' as const,
          errorMessage: 'HTTP 500 server error',
        }),
    ])
    backup.setResponses([
      () => {
        backupCalled = true
        return fauxAssistantMessage([fauxText('should-not-run')], { stopReason: 'stop' as const })
      },
    ])

    const { harness, conversationId } = await openScoutHarness(agentDir, workspace, providers)
    try {
      const result = await harness.prompt(conversationId, 'run scout')
      expect(result.status).toBe('done')
      expect(backupCalled).toBe(false)
    } finally {
      await harness.close()
    }
  })

  it('projects model, thinkingLevel, and failoverTrail onto OpenPiSubagentNode', () => {
    const nodes = projectSubagents(1, undefined, {
      agents: {},
      foregroundRuns: {
        '7': {
          taskId: 7 as never,
          conversationId: 2 as never,
          title: 'Scout Run',
          preset: 'scout',
          taskPreview: 'find issue',
          status: 'completed',
          startedAt: 100,
          completedAt: 200,
          model: 'backup/secondary',
          thinkingLevel: 'high',
          failoverTrail: [{ model: 'broken/primary', reason: 'HTTP 429' }],
        },
      },
    })
    expect(nodes[0]?.model).toBe('backup/secondary')
    expect(nodes[0]?.thinkingLevel).toBe('high')
    expect(nodes[0]?.failoverTrail).toEqual([{ model: 'broken/primary', reason: 'HTTP 429' }])
  })
})
