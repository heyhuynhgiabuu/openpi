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
import { durableSessionPath } from '../electron/session/durablePath'
import { sendAuthorizedSubagentMessage } from '../electron/session/durableSubagentAuth'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import { sendSubagentMessageRequestSchema } from '../src/lib/ipc/conversationView'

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

describe('durable foreground subagent persistence & direct messaging boundaries', () => {
  it('persists foreground runs after completion, blocks foreground direct messages, and delivers background messages without waking parent', async () => {
    const dir = makeTempDir('openpi-subagent-fg-')
    const workspace = makeTempDir('openpi-ws-fg-')
    const agentsDir = path.join(workspace, '.pi', 'agents')
    fs.mkdirSync(agentsDir, { recursive: true })
    fs.writeFileSync(
      path.join(agentsDir, 'explore.md'),
      '---\nname: explore\ndescription: Read-only codebase explorer\nreadonly: true\n---\nExplore concisely.\n'
    )

    const dbPath = path.join(dir, 'openpi.sqlite')
    const faux = fauxProvider()
    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall(
            'subagent',
            { title: 'Overlays CSS Explorer', task: 'Inspect overlays CSS', preset: 'explore' },
            { id: 'fg-1' }
          ),
        ],
        { stopReason: 'toolUse' }
      ),
      fauxAssistantMessage('## Findings\n- All clean'),
      fauxAssistantMessage([fauxToolCall('tool_search', { query: 'subagent' }, { id: 'ts-bg' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage(
        [
          fauxToolCall(
            'subagent_spawn',
            { name: 'watcher', task: 'initial check' },
            { id: 'bg-1' }
          ),
        ],
        { stopReason: 'toolUse' }
      ),
      fauxAssistantMessage('watcher initial answer'),
      fauxAssistantMessage('parent acknowledged'),
      fauxAssistantMessage('parent processed watcher completion'),
      fauxAssistantMessage('watcher direct human reply'),
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const model = { provider: faux.provider.id, modelId: faux.models[0].id }

    const unified = await openUnifiedDatabase(dbPath)
    const index = await SessionIndexStore.open(unified.db)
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
      const created = await harness.createConversation({ cwd: workspace, model })
      const parentId = created.conversationId
      await index.upsertDurableSession({
        path: durableSessionPath(parentId),
        sessionId: `durable-${parentId}`,
        cwd: workspace,
        title: 'Parent session',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        durableConversationId: parentId,
        rootConversationId: parentId,
      })

      const meta = {
        sessionId: `durable-${parentId}`,
        sessionName: 'Parent session',
        cwd: workspace,
        model: null,
        thinkingLevel: 'medium',
      }
      await harness.prompt(parentId, 'run explore then spawn watcher')
      await harness.waitIdle()

      const snap = await harness.getConversationSnapshot(parentId, meta)
      const fgNode = snap.subagents.find((s) => !s.background && s.preset === 'explore')
      expect(fgNode).toBeDefined()
      expect(fgNode?.status).toBe('completed')
      expect(fgNode?.title).toBe('Overlays CSS Explorer')
      expect(fgNode?.taskPreview).toBe('Inspect overlays CSS')
      const fgChildId = fgNode?.childConversationIds[0]
      expect(typeof fgChildId).toBe('number')

      const bgNode = snap.subagents.find((s) => s.background && s.name === 'watcher')
      expect(bgNode).toBeDefined()
      const bgChildId = bgNode?.childConversationIds[0]
      expect(typeof bgChildId).toBe('number')
      if (typeof fgChildId !== 'number' || typeof bgChildId !== 'number') {
        throw new Error('missing child ids')
      }

      // Foreground subagents reject direct human messaging (ownership coupled to parent).
      const fgSend = await sendAuthorizedSubagentMessage(
        parentId,
        fgChildId,
        'follow up',
        'followUp',
        harness,
        index
      )
      expect(fgSend.sent).toBe(false)
      expect(fgSend.error).toContain('background')

      // Direct human message to background subagent succeeds WITHOUT waking parent.
      const parentEntriesBefore = snap.entries.length
      let resolveChildSettled: (() => void) | undefined
      const childSettled = new Promise<void>((resolve) => {
        resolveChildSettled = resolve
      })
      const stopWatch = await harness.watchRunSettled(bgChildId, () => {
        resolveChildSettled?.()
      })
      const bgSend = await sendAuthorizedSubagentMessage(
        parentId,
        bgChildId,
        'human side question',
        'followUp',
        harness,
        index
      )
      expect(bgSend).toEqual({ sent: true, conversationId: bgChildId, mode: 'followUp' })
      await childSettled
      await stopWatch()
      await harness.waitIdle()

      // Invariant #4: child conversation is NOT tracked top-level and NOT inserted into `sessions`.
      expect(harness.hasConversation(bgChildId)).toBe(false)
      expect((await index.listSessions({}, null, workspace)).map((s) => s.path)).toEqual([
        durableSessionPath(parentId),
      ])

      // Cross-parent & unauthorized parent rejection.
      const otherParent = (await harness.createConversation({ cwd: workspace, model }))
        .conversationId
      await index.upsertDurableSession({
        path: durableSessionPath(otherParent),
        sessionId: `durable-${otherParent}`,
        cwd: workspace,
        title: 'Other parent',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        durableConversationId: otherParent,
        rootConversationId: otherParent,
      })
      await expect(
        sendAuthorizedSubagentMessage(otherParent, bgChildId, 'hijack', 'followUp', harness, index)
      ).rejects.toThrow(/Unauthorized durable subagent conversation/)
      await expect(
        sendAuthorizedSubagentMessage(999_999, bgChildId, 'hijack', 'followUp', harness, index)
      ).rejects.toThrow(/Unauthorized durable parent session/)

      await harness.openConversation({ conversationId: bgChildId, cwd: workspace })
      const childSnap = await harness.getConversationSnapshot(bgChildId, {
        ...meta,
        sessionId: `durable-${bgChildId}`,
      })
      expect(JSON.stringify(childSnap.entries)).toContain('human side question')
      expect(JSON.stringify(childSnap.entries)).toContain('watcher direct human reply')

      const parentSnapAfter = await harness.getConversationSnapshot(parentId, meta)
      expect(parentSnapAfter.entries.length).toBe(parentEntriesBefore)

      // Stopped background subagent rejects further direct messages cleanly.
      await harness.stopSubagent(parentId, { name: 'watcher' })
      const stoppedSend = await sendAuthorizedSubagentMessage(
        parentId,
        bgChildId,
        'after stop',
        'followUp',
        harness,
        index
      )
      expect(stoppedSend.sent).toBe(false)
      expect(stoppedSend.error).toMatch(/stopped/i)

      // Close and reopen real SQLite store on a fresh harness: foreground run survives restart.
      await harness.close()
      await unified.close()
      const reopenedDb = await openUnifiedDatabase(dbPath)
      const reopenedHarness = await openMultiDurableHarness({
        storage: reopenedDb.storage,
        models,
        isWorkspaceTrusted: () => true,
        tools: true,
        codemode: false,
        policy: false,
        useLocalDaemon: false,
      })
      try {
        await reopenedHarness.openConversation({ conversationId: parentId, cwd: workspace })
        const afterRestart = await reopenedHarness.getConversationSnapshot(parentId, meta)
        const persistedFg = afterRestart.subagents.find(
          (s) => !s.background && s.preset === 'explore'
        )
        expect(persistedFg).toBeDefined()
        expect(persistedFg?.status).toBe('completed')
        expect(persistedFg?.title).toBe('Overlays CSS Explorer')
        expect(persistedFg?.taskPreview).toBe('Inspect overlays CSS')
      } finally {
        await reopenedHarness.close()
        await reopenedDb.close()
      }
    } finally {
      await harness.close().catch(() => undefined)
      await unified.close().catch(() => undefined)
    }
  }, 20_000)

  it('validates SEND_SUBAGENT_MESSAGE request schema boundaries', () => {
    expect(
      sendSubagentMessageRequestSchema.safeParse({
        parentConversationId: 1,
        childConversationId: 2,
        message: '   ',
        mode: 'followUp',
      }).success
    ).toBe(false)
    expect(
      sendSubagentMessageRequestSchema.safeParse({
        parentConversationId: 1,
        childConversationId: 2,
        message: 'x'.repeat(32_001),
        mode: 'steer',
      }).success
    ).toBe(false)
    expect(
      sendSubagentMessageRequestSchema.safeParse({
        parentConversationId: 1,
        childConversationId: 2,
        message: 'check status',
        mode: 'invalid',
      }).success
    ).toBe(false)
    expect(
      sendSubagentMessageRequestSchema.safeParse({
        parentConversationId: 1,
        childConversationId: 2,
        message: 'check status',
        mode: 'steer',
      }).success
    ).toBe(true)
  })
})
