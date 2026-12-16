import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { afterEach, describe, expect, it } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { conversationViewToMessages } from '../src/lib/conversationViewAdapter'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('codingTools write wrapper diff stats', () => {
  it('emits created/added/removed for newly created files and overwrites', async () => {
    const dir = makeTempDir('openpi-write-stats-')
    const ws = makeTempDir('openpi-write-ws-')
    const dbPath = path.join(dir, 'openpi.sqlite')
    const faux = fauxProvider()
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall('write', { path: 'hello.txt', content: 'a\nb\nc\n' }, { id: 'w1' })],
        { stopReason: 'toolUse' }
      ),
      fauxAssistantMessage(
        [fauxToolCall('write', { path: 'hello.txt', content: 'a\nB\nc\n' }, { id: 'w2' })],
        { stopReason: 'toolUse' }
      ),
      fauxAssistantMessage('done'),
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const model = { provider: faux.provider.id, modelId: faux.models[0].id }
    const unified = await openUnifiedDatabase(dbPath)
    const harness = await openMultiDurableHarness({
      storage: unified.storage,
      models,
      isWorkspaceTrusted: () => true,
      tools: true,
      codemode: false,
      policy: false,
      useLocalDaemon: false,
    })
    try {
      const { conversationId } = await harness.createConversation({ cwd: ws, model })
      await harness.prompt(conversationId, 'write twice')
      await harness.waitIdle()
      const snap = await harness.getConversationSnapshot(conversationId, {
        sessionId: `durable-${conversationId}`,
        sessionName: 'Write stats',
        cwd: ws,
        model: null,
        thinkingLevel: 'off',
      })
      const messages = conversationViewToMessages(snap)
      const cards = messages.flatMap((m) => (m.role === 'assistant' ? m.toolCards : []))
      const createCard = cards.find((c) => c.toolCallId === 'w1')
      const overwriteCard = cards.find((c) => c.toolCallId === 'w2')
      expect(createCard?.details).toMatchObject({ created: true, added: 3, removed: 0 })
      expect(overwriteCard?.details).toMatchObject({ created: false, added: 1, removed: 1 })
    } finally {
      await harness.close()
      await unified.close()
    }
  }, 20_000)
})
