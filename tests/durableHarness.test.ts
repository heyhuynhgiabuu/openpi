import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  type MutableModels,
} from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { describe, expect, it, vi } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import type { ConversationViewPatch } from '../src/lib/ipc'
import { openTestMultiHarness } from './helpers/openTestMultiHarness'

/** Adapter facts against real MultiDurableHarness (no network: the faux provider scripts answers). */

const ANSWER_1 = 'durable says hello'
const ANSWER_2 = 'durable answers again'
const CWD = '/work'

const metaFor = (conversationId: number) => ({
  sessionId: `durable-${conversationId}`,
  sessionName: null,
  cwd: CWD,
  model: null,
  thinkingLevel: null,
})

function fauxSetup(answers: string[]) {
  const faux = fauxProvider()
  faux.setResponses(
    answers.map((text) => fauxAssistantMessage([fauxText(text)], { stopReason: 'stop' as const }))
  )
  return {
    registerProviders: (models: MutableModels) => {
      models.setProvider(faux.provider)
    },
    model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
  }
}

describe('durable harness adapter', () => {
  it('runs a prompt end-to-end over memory storage', async () => {
    const setup = fauxSetup([ANSWER_1])
    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: setup.model,
      cwd: CWD,
      registerProviders: setup.registerProviders,
      tools: false,
      policy: false,
    })
    try {
      const result = await harness.prompt(conversationId, 'ping')
      expect(result.status).toBe('done')
      expect(result.answerText).toBe(ANSWER_1)
      const snap = await harness.getConversationSnapshot(conversationId, metaFor(conversationId))
      const roles = snap.entries.map((m) => m.role)
      expect(roles).toContain('user')
      expect(roles).toContain('assistant')
      const assistants = snap.entries.filter((m) => m.role === 'assistant')
      expect(assistants).toHaveLength(1)
      expect(JSON.stringify(assistants[0])).toContain(ANSWER_1)
    } finally {
      await harness.close()
    }
  })

  it('keeps history across close and reopen over unified SQLite storage', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'openpi-durable-'))
    const dbPath = join(directory, 'openpi.sqlite')
    try {
      const first = fauxSetup([ANSWER_1])
      const models1 = createModels()
      first.registerProviders(models1)
      const db1 = await openUnifiedDatabase(dbPath)
      const h1 = await openMultiDurableHarness({
        storage: db1.storage,
        models: models1,
        useLocalDaemon: false,
        sandbox: 'off',
        tools: false,
        policy: false,
      })
      let conversationId: number
      try {
        const created = await h1.createConversation({ cwd: CWD, model: first.model })
        conversationId = created.conversationId
        const result = await h1.prompt(conversationId, 'first')
        expect(result.answerText).toBe(ANSWER_1)
      } finally {
        await h1.close()
        await db1.close()
      }

      const second = fauxSetup([ANSWER_2])
      const models2 = createModels()
      second.registerProviders(models2)
      const db2 = await openUnifiedDatabase(dbPath)
      const h2 = await openMultiDurableHarness({
        storage: db2.storage,
        models: models2,
        useLocalDaemon: false,
        sandbox: 'off',
        tools: false,
        policy: false,
      })
      try {
        await h2.openConversation({ conversationId, cwd: CWD })
        const before = await h2.getConversationSnapshot(conversationId, metaFor(conversationId))
        const assistants = before.entries.filter((m) => m.role === 'assistant')
        expect(assistants).toHaveLength(1)
        expect(JSON.stringify(assistants[0])).toContain(ANSWER_1)
        const result = await h2.prompt(conversationId, 'second')
        expect(result.answerText).toBe(ANSWER_2)
      } finally {
        await h2.close()
        await db2.close()
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('streams view updates through subscribeView', async () => {
    const setup = fauxSetup([ANSWER_1])
    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: setup.model,
      cwd: CWD,
      registerProviders: setup.registerProviders,
      tools: false,
      policy: false,
    })
    const patches: ConversationViewPatch[] = []
    const stop = await harness.subscribeView(
      conversationId,
      () => metaFor(conversationId),
      (patch) => patches.push(patch)
    )
    try {
      await harness.prompt(conversationId, 'watched')
      await vi.waitFor(() => expect(JSON.stringify(patches)).toContain(ANSWER_1), { timeout: 2000 })
    } finally {
      await stop()
      await harness.close()
    }
  })
})
