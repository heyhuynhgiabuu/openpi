import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { discoverContextFiles } from '../electron/pi/durable/contextFiles'
import { openDurableHarness } from '../electron/pi/durable/harness'

const dirs: string[] = []

function makeTree(): { root: string; agentDir: string; parent: string; workspace: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-ctx-files-'))
  dirs.push(root)
  const agentDir = path.join(root, 'agent')
  const parent = path.join(root, 'org')
  const workspace = path.join(parent, 'repo')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  return { root, agentDir, parent, workspace }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('discoverContextFiles', () => {
  it('loads global AGENTS.md and falls back to CLAUDE.md when AGENTS.md is absent', () => {
    const { agentDir, workspace } = makeTree()
    writeFileSync(path.join(agentDir, 'CLAUDE.md'), 'global claude instructions')
    const found = discoverContextFiles({ userAgentDir: agentDir, workspacePath: workspace })
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ scope: 'global', content: 'global claude instructions' })

    writeFileSync(path.join(agentDir, 'AGENTS.md'), 'global agents instructions')
    const preferred = discoverContextFiles({ userAgentDir: agentDir, workspacePath: workspace })
    expect(preferred).toHaveLength(1)
    expect(preferred[0]).toMatchObject({ scope: 'global', content: 'global agents instructions' })
  })

  it('blocks project and ancestor context files when workspace is untrusted', () => {
    const { agentDir, parent, workspace } = makeTree()
    writeFileSync(path.join(agentDir, 'AGENTS.md'), 'global rule')
    writeFileSync(path.join(parent, 'AGENTS.md'), 'org rule')
    writeFileSync(path.join(workspace, 'AGENTS.md'), 'repo rule')

    const untrusted = discoverContextFiles({
      userAgentDir: agentDir,
      workspacePath: workspace,
      projectTrusted: false,
    })
    expect(untrusted.map((f) => f.content)).toEqual(['global rule'])

    const trusted = discoverContextFiles({
      userAgentDir: agentDir,
      workspacePath: workspace,
      projectTrusted: true,
    })
    expect(trusted.map((f) => f.content)).toEqual(['global rule', 'org rule', 'repo rule'])
  })

  it('injects discovered context files into the durable harness system prompt', async () => {
    const { agentDir, workspace } = makeTree()
    writeFileSync(path.join(workspace, 'AGENTS.md'), 'ALWAYS_USE_ZOD_AT_BOUNDARIES')

    let seenContext = ''
    const faux = fauxProvider()
    faux.setResponses([
      (context) => {
        seenContext = JSON.stringify(context)
        return fauxAssistantMessage([fauxText('acknowledged')], { stopReason: 'stop' as const })
      },
    ])
    const harness = await openDurableHarness({
      backend: 'memory',
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      registerProviders: (models) => models.setProvider(faux.provider),
      userAgentDir: agentDir,
      workspacePath: workspace,
      projectTrusted: true,
      codemode: false,
    })
    try {
      const result = await harness.prompt('hello')
      expect(result.status).toBe('done')
      expect(seenContext).toContain('ALWAYS_USE_ZOD_AT_BOUNDARIES')
    } finally {
      await harness.close()
    }
  })
})
