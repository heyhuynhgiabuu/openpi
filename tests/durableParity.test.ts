import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TranscriptContext } from '@earendil-works/pi-ai'
import { fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openTestMultiHarness } from './helpers/openTestMultiHarness'

/**
 * Phase 8.2a/8.2b end-to-end: the parity extensions are installed in the real Harness, so a skill
 * reaches the model as prompt context and the policy gate blocks a hard-protected write.
 * The faux provider's response factory receives the request context, which is what we assert on.
 */

let root = ''
let agentDir = ''
let workspacePath = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'openpi-parity-'))
  agentDir = join(root, 'agent')
  workspacePath = join(root, 'workspace')
  await mkdir(agentDir, { recursive: true })
  await mkdir(workspacePath, { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function fauxSetup() {
  const faux = fauxProvider()
  const contexts: TranscriptContext[] = []
  return {
    faux,
    contexts,
    registerProviders: (models: { setProvider: (provider: typeof faux.provider) => void }) => {
      models.setProvider(faux.provider)
    },
    model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
  }
}

describe('durable parity extensions end-to-end', () => {
  it('delivers a discovered skill to the model as prompt context', async () => {
    const skillDir = join(agentDir, 'skills', 'review')
    await mkdir(skillDir, { recursive: true })
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: review\ndescription: Review a diff carefully\n---\n\nREVIEW-SKILL-BODY\n',
      'utf-8'
    )
    const setup = fauxSetup()
    setup.faux.setResponses([
      (context) => {
        setup.contexts.push(context)
        return fauxAssistantMessage([fauxText('done')], { stopReason: 'stop' as const })
      },
    ])
    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: setup.model,
      cwd: workspacePath,
      registerProviders: setup.registerProviders,
      userAgentDir: agentDir,
      isWorkspaceTrusted: () => true,
      codemode: false,
    })
    try {
      await harness.prompt(conversationId, 'hello')
      expect(setup.contexts.length).toBeGreaterThan(0)
      const serialized = JSON.stringify(setup.contexts)
      expect(serialized).toContain('**review**')
      expect(serialized).toContain('Review a diff carefully')
      expect(serialized).not.toContain('REVIEW-SKILL-BODY')
    } finally {
      await harness.close()
    }
  })

  it('blocks a hard-protected write through the installed policy hook', async () => {
    const setup = fauxSetup()
    setup.faux.setResponses([
      fauxAssistantMessage(
        [
          {
            type: 'toolCall',
            id: 'call-1',
            name: 'write',
            arguments: { path: '~/.ssh/id_rsa', content: 'x' },
          } as never,
        ],
        { stopReason: 'toolUse' as const }
      ),
      (context) => {
        setup.contexts.push(context)
        return fauxAssistantMessage([fauxText('done')], { stopReason: 'stop' as const })
      },
    ])
    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: setup.model,
      cwd: workspacePath,
      registerProviders: setup.registerProviders,
      codemode: false,
    })
    try {
      await harness.prompt(conversationId, 'write the key')
      // The blocked tool result is what the model sees on its next request.
      const second = setup.contexts.at(-1)
      expect(JSON.stringify(second ?? {})).toContain('desktop policy')
    } finally {
      await harness.close()
    }
  })
})

describe('durable harness event feed', () => {
  it('exposes the renderer feed through the adapter', async () => {
    const setup = fauxSetup()
    setup.faux.setResponses([
      (context) => {
        setup.contexts.push(context)
        return fauxAssistantMessage([fauxText('adapter streams')], { stopReason: 'stop' as const })
      },
    ])
    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: setup.model,
      cwd: workspacePath,
      registerProviders: setup.registerProviders,
      codemode: false,
    })
    const seen: string[] = []
    const stop = await harness.subscribeEvents(conversationId, (event) => {
      seen.push(String(event.type))
    })
    try {
      await harness.prompt(conversationId, 'hello')
      // The snapshot only seeds the translator; the renderer is never sent it.
      expect(seen).not.toContain('snapshot')
      // The adapter speaks the renderer's vocabulary, not pi-durable's.
      expect(seen).toContain('agent_start')
      expect(seen).toContain('message_end')
    } finally {
      await stop()
      await harness.close()
    }
  })
})
