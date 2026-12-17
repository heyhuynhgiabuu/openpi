import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { discoverSubagentPresets } from '../electron/pi/durable/subagentAgents'
import {
  parseProviderModelRef,
  parseSubagentModelSpecs,
  resolveSubagentModelPlan,
} from '../electron/pi/durable/subagentModels'
import { normalizeSubagentsSettings } from '../electron/services/settingsSchemas'
import { createOpenPiSettingsStore } from '../electron/services/settingsStore'
import { getSettings, saveSettings } from '../electron/services/settingsHost'

const dirs: string[] = []

function makeEnv(): { agentDir: string; workspace: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-subagent-models-'))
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

describe('subagent frontmatter & model spec parsing', () => {
  it('parses YAML multi-line models lists with inline thinking and nested slashes in modelId', () => {
    const { agentDir, workspace } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'agents', 'general.md'),
      [
        '---',
        'description: General worker',
        'models:',
        '  - hive/deepseek-ai/deepseek-v4.1-flash-1017 high',
        '  - anthropic/claude-sonnet-5-5 medium',
        'proactive: true',
        'hidden: true',
        'max_turns: 15',
        'disallowed_tools: write, bash',
        '---',
        'Execute bounded work.',
        '',
      ].join('\n')
    )

    const presets = discoverSubagentPresets({ userAgentDir: agentDir, workspacePath: workspace })
    expect(presets).toHaveLength(1)
    const general = presets[0]
    expect(general?.model).toBe('hive/deepseek-ai/deepseek-v4.1-flash-1017')
    expect(general?.thinking).toBe('high')
    expect(general?.modelSpecs).toEqual([
      { model: 'hive/deepseek-ai/deepseek-v4.1-flash-1017', thinking: 'high' },
      { model: 'anthropic/claude-sonnet-5-5', thinking: 'medium' },
    ])
    expect(general?.maxTurns).toBe(15)
    expect(general?.disallowedTools).toEqual(['write', 'bash'])
    expect(general?.proactive).toBe(true)
    expect(general?.hidden).toBe(true)
  })

  it('splits provider/modelId strictly on the first slash and deduplicates specs', () => {
    expect(parseProviderModelRef('hive/deepseek-ai/deepseek-v4.1-flash-1017')).toEqual({
      provider: 'hive',
      modelId: 'deepseek-ai/deepseek-v4.1-flash-1017',
    })
    expect(parseProviderModelRef('invalid-without-slash')).toBeNull()
    expect(
      parseSubagentModelSpecs(
        ['anthropic/claude-haiku low', 'anthropic/claude-haiku high', 'openai/gpt-5'],
        undefined,
        'medium'
      )
    ).toEqual([
      { model: 'anthropic/claude-haiku', thinking: 'low' },
      { model: 'openai/gpt-5', thinking: 'medium' },
    ])
  })
})

describe('resolveSubagentModelPlan precedence & pre-flight checks', () => {
  function setupModels() {
    const p1 = fauxProvider({
      provider: 'p1',
      models: [
        { id: 'fast', name: 'Fast', reasoning: true },
        { id: 'plain', name: 'Plain', reasoning: false },
      ],
    })
    const p2 = fauxProvider({
      provider: 'p2',
      models: [{ id: 'deep/v2', name: 'Deep V2', reasoning: true }],
    })
    const models = createModels()
    models.setProvider(p1.provider)
    models.setProvider(p2.provider)
    return { models, p1, p2 }
  }

  it('enforces 4-tier precedence and stops immediately on case-insensitive preset inherit override', async () => {
    const { models } = setupModels()
    const preset = {
      name: 'Explore',
      modelSpecs: [{ model: 'p1/fast', thinking: 'low' }],
      thinking: 'low',
    }
    const parentModel = { provider: 'p2', modelId: 'deep/v2' }

    // 1. Settings preset override 'inherit' (case-insensitive) beats frontmatter AND does NOT fall through to defaultModel.
    const inherited = await resolveSubagentModelPlan({
      preset,
      settings: {
        defaultModel: { provider: 'p1', modelId: 'plain', thinkingLevel: 'off' },
        presetModels: { explore: 'inherit' },
      },
      parentModel,
      parentThinking: 'high',
      models,
    })
    expect(inherited.ok).toBe(true)
    if (inherited.ok) {
      expect(inherited.source).toBe('inherit')
      expect(inherited.candidates[0]?.ref).toEqual(parentModel)
      expect(inherited.candidates[0]?.thinkingLevel).toBe('high')
    }

    // 2. Settings preset explicit override beats frontmatter.
    const overridden = await resolveSubagentModelPlan({
      preset,
      settings: {
        presetModels: { EXPLORE: { provider: 'p1', modelId: 'plain', thinkingLevel: 'high' } },
      },
      parentModel,
      parentThinking: 'high',
      models,
    })
    expect(overridden.ok).toBe(true)
    if (overridden.ok) {
      expect(overridden.source).toBe('override')
      expect(overridden.candidates[0]?.ref).toEqual({ provider: 'p1', modelId: 'plain' })
      // Non-reasoning model clamps thinkingLevel to 'off'.
      expect(overridden.candidates[0]?.thinkingLevel).toBe('off')
    }

    // 3. Frontmatter beats settings.defaultModel.
    const fromFrontmatter = await resolveSubagentModelPlan({
      preset,
      settings: { defaultModel: { provider: 'p1', modelId: 'plain' } },
      parentModel,
      parentThinking: 'high',
      requestedThinking: 'max',
      models,
    })
    expect(fromFrontmatter.ok).toBe(true)
    if (fromFrontmatter.ok) {
      expect(fromFrontmatter.source).toBe('frontmatter')
      expect(fromFrontmatter.candidates[0]?.ref).toEqual({ provider: 'p1', modelId: 'fast' })
      // Frontmatter thinking ('low') wins over call-level requestedThinking ('max').
      expect(fromFrontmatter.candidates[0]?.thinkingLevel).toBe('low')
    }

    // 4. Call-level requestedThinking applies only when preset/settings omit thinking.
    const callThinking = await resolveSubagentModelPlan({
      preset: { name: 'custom', modelSpecs: [{ model: 'p1/fast' }] },
      parentModel,
      parentThinking: 'high',
      requestedThinking: 'low',
      models,
    })
    expect(callThinking.ok).toBe(true)
    if (callThinking.ok) {
      expect(callThinking.candidates[0]?.thinkingLevel).toBe('low')
    }
  })

  it('skips unknown/unauthenticated candidates and fails loudly when explicit chain has zero usable models', async () => {
    const { models } = setupModels()
    const origCheckAuth = models.checkAuth.bind(models)
    models.checkAuth = async (provider) => (provider === 'p1' ? undefined : origCheckAuth(provider))

    const partial = await resolveSubagentModelPlan({
      preset: {
        name: 'general',
        modelSpecs: [
          { model: 'p1/fast', thinking: 'low' },
          { model: 'missing/nope', thinking: 'high' },
          { model: 'p2/deep/v2', thinking: 'medium' },
        ],
      },
      parentModel: { provider: 'p2', modelId: 'deep/v2' },
      parentThinking: 'high',
      models,
    })
    expect(partial.ok).toBe(true)
    if (partial.ok) {
      expect(partial.candidates.map((c) => c.label)).toEqual(['p2/deep/v2'])
      expect(partial.skipped).toHaveLength(2)
    }

    const exhausted = await resolveSubagentModelPlan({
      preset: {
        name: 'broken',
        modelSpecs: [{ model: 'p1/fast', thinking: 'low' }],
      },
      parentModel: { provider: 'p2', modelId: 'deep/v2' },
      parentThinking: 'high',
      models,
    })
    expect(exhausted.ok).toBe(false)
    if (!exhausted.ok) {
      expect(exhausted.error).toContain('not authenticated')
    }
  })
})

describe('subagent settings normalization and trust gating', () => {
  it('preserves valid subagents settings while dropping malformed entries and respects project trust', () => {
    const { agentDir, workspace } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({
        subagents: {
          defaultModel: {
            provider: 'anthropic',
            modelId: 'claude-haiku-5-5',
            thinkingLevel: 'low',
          },
          presetModels: {
            Explore: { provider: 'anthropic', modelId: 'claude-opus-5-5', thinkingLevel: 'high' },
            bad: { provider: '' },
          },
        },
      })
    )
    writeFileSync(
      path.join(workspace, '.pi', 'settings.json'),
      JSON.stringify({
        subagents: {
          defaultModel: { provider: 'openai', modelId: 'gpt-5', thinkingLevel: 'high' },
          presetModels: {
            explore: 'inherit',
          },
        },
      })
    )

    const untrustedStore = createOpenPiSettingsStore({
      agentDir,
      cwd: workspace,
      projectTrusted: false,
    })
    expect(untrustedStore.getSubagentsSettings()).toEqual({
      defaultModel: { provider: 'anthropic', modelId: 'claude-haiku-5-5', thinkingLevel: 'low' },
      presetModels: {
        explore: { provider: 'anthropic', modelId: 'claude-opus-5-5', thinkingLevel: 'high' },
      },
    })

    const trustedStore = createOpenPiSettingsStore({
      agentDir,
      cwd: workspace,
      projectTrusted: true,
    })
    expect(trustedStore.getSubagentsSettings().defaultModel).toEqual({
      provider: 'openai',
      modelId: 'gpt-5',
      thinkingLevel: 'high',
    })
    expect(trustedStore.getSubagentsSettings().presetModels?.explore).toBe('inherit')
    const sanitized = normalizeSubagentsSettings({
      presetModels: {
        __PROTO__: { provider: 'evil', modelId: 'x' },
        ' __proto__ ': { provider: 'evil', modelId: 'y' },
        Constructor: { provider: 'evil', modelId: 'z' },
        Prototype: { provider: 'evil', modelId: 'w' },
        Valid: 'inherit',
      },
    })
    expect(Object.getPrototypeOf(sanitized?.presetModels)).toBe(Object.prototype)
    expect(sanitized?.presetModels).toEqual({ valid: 'inherit' })

    expect(getSettings(agentDir, workspace, false).project).toEqual({})
    expect(() =>
      saveSettings('project', { defaultModel: 'x' }, agentDir, workspace, false)
    ).toThrow(/untrusted/i)
  })
})
