import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it } from 'vitest'
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { openTestMultiHarness } from './helpers/openTestMultiHarness'
import { deepMerge } from '../electron/services/settingsHost'

const dirs: string[] = []

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('subagent settings trust & prototype safety', () => {
  it('blocks __proto__ pollution in settingsHost.deepMerge', () => {
    const polluted = deepMerge({}, JSON.parse('{"__proto__":{"polluted":true},"ok":1}'))
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined()
    expect(polluted.ok).toBe(1)
  })

  it('fails closed on .pi/settings.json when MultiDurableHarness omits isWorkspaceTrusted', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'openpi-subagent-trust-'))
    dirs.push(root)
    const agentDir = path.join(root, 'agent')
    const workspace = path.join(root, 'workspace')
    mkdirSync(path.join(agentDir, 'agents'), { recursive: true })
    mkdirSync(path.join(workspace, '.pi'), { recursive: true })
    writeFileSync(
      path.join(workspace, '.pi', 'settings.json'),
      JSON.stringify({ subagents: { defaultModel: { provider: 'untrusted', modelId: 'hijack' } } })
    )

    const main = fauxProvider({ provider: 'main', models: [{ id: 'ok', name: 'OK' }] })
    let childRan = false
    main.setResponses([
      () =>
        fauxAssistantMessage([fauxToolCall('subagent', { task: 'ping' }, { id: 'c1' })], {
          stopReason: 'toolUse' as const,
        }),
      () => {
        childRan = true
        return fauxAssistantMessage([fauxText('pong')], { stopReason: 'stop' as const })
      },
      () => fauxAssistantMessage([fauxText('done')], { stopReason: 'stop' as const }),
    ])
    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: { provider: 'main', modelId: 'ok' },
      cwd: workspace,
      registerProviders: (models) => models.setProvider(main.provider),
      userAgentDir: agentDir,
      codemode: false,
    })
    try {
      const res = await harness.prompt(conversationId, 'go')
      expect(res.status).toBe('done')
      expect(childRan).toBe(true)
    } finally {
      await harness.close()
    }
  })
})
