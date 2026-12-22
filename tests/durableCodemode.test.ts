import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it } from 'vitest'
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { openTestMultiHarness } from './helpers/openTestMultiHarness'

const dirs: string[] = []

function makeEnv(): { agentDir: string; workspace: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-codemode-'))
  dirs.push(root)
  const agentDir = path.join(root, 'agent')
  const workspace = path.join(root, 'workspace')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  return { agentDir, workspace }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('durable codemode wiring', () => {
  it('installs codemode by default and executes a QuickJS script calling tools.read', async () => {
    const { agentDir, workspace } = makeEnv()
    writeFileSync(path.join(workspace, 'note.txt'), 'codemode-works-42')

    let firstTurnContext = ''
    let secondTurnContext = ''
    const faux = fauxProvider()
    faux.setResponses([
      (context) => {
        firstTurnContext = JSON.stringify(context)
        return fauxAssistantMessage(
          [
            fauxToolCall('codemode', {
              code: 'const r = await tools.read({ path: "note.txt" }); return r;',
            }),
          ],
          { stopReason: 'toolUse' as const }
        )
      },
      (context) => {
        secondTurnContext = JSON.stringify(context)
        return fauxAssistantMessage([fauxText('done')], { stopReason: 'stop' as const })
      },
    ])

    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      cwd: workspace,
      registerProviders: (models) => models.setProvider(faux.provider),
      userAgentDir: agentDir,
      isWorkspaceTrusted: () => true,
      policy: false,
    })
    try {
      const result = await harness.prompt(conversationId, 'read note via codemode')
      expect(result.status).toBe('done')
      expect(firstTurnContext).toContain('"name":"codemode"')
      expect(secondTurnContext).toContain('codemode-works-42')
    } finally {
      await harness.close()
    }
  })

  it('respects -builtin:codemode in settings.json', async () => {
    const { agentDir, workspace } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({ extensions: ['-builtin:codemode'] })
    )

    let seenContext = ''
    const faux = fauxProvider()
    faux.setResponses([
      (context) => {
        seenContext = JSON.stringify(context)
        return fauxAssistantMessage([fauxText('ok')], { stopReason: 'stop' as const })
      },
    ])

    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      cwd: workspace,
      registerProviders: (models) => models.setProvider(faux.provider),
      userAgentDir: agentDir,
      isWorkspaceTrusted: () => true,
      policy: false,
    })
    try {
      const result = await harness.prompt(conversationId, 'hi')
      expect(result.status).toBe('done')
      expect(seenContext).not.toContain('"name":"codemode"')
    } finally {
      await harness.close()
    }
  })
})
