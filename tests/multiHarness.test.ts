import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { createConversationViewClient } from '../src/lib/conversationViewClient'
import type { ConversationViewPatch } from '../src/lib/ipc'

describe('openMultiDurableHarness (Slice 3.3)', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('hosts concurrent conversations across two workspaces without aborting either', async () => {
    const wsA = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mh-a-'))
    const wsB = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mh-b-'))
    dirs.push(wsA, wsB)

    const faux = fauxProvider()
    faux.setResponses([
      fauxAssistantMessage(fauxText('reply-from-A')),
      fauxAssistantMessage(fauxText('reply-from-B')),
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const model = models.getModels()[0]
    expect(model).toBeDefined()
    if (!model) return
    const modelRef = { provider: model.provider, modelId: model.id }

    const harness = await openMultiDurableHarness({
      storage: new MemoryStorage(),
      models,
      tools: false,
      codemode: false,
      subagents: false,
      useLocalDaemon: false,
    })

    try {
      const convA = await harness.createConversation({ cwd: wsA, model: modelRef })
      const convB = await harness.createConversation({ cwd: wsB, model: modelRef })
      expect(convA.conversationId).not.toBe(convB.conversationId)
      expect(harness.listOpenConversationIds()).toContain(convA.conversationId)
      expect(harness.listOpenConversationIds()).toContain(convB.conversationId)

      const [resA, resB] = await Promise.all([
        harness.prompt(convA.conversationId, 'hello A'),
        harness.prompt(convB.conversationId, 'hello B'),
      ])
      expect(resA.status).toBe('done')
      expect(resB.status).toBe('done')
      expect([resA.answerText, resB.answerText].sort()).toEqual(['reply-from-A', 'reply-from-B'])
    } finally {
      await harness.close()
    }
  })

  it('reports aborted on the settle to every event subscription (no flag competition)', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mh-abort-'))
    dirs.push(ws)

    const faux = fauxProvider()
    // Hold the run open until the abort lands.
    let release: (() => void) | undefined
    const gate = new Promise<void>((r) => {
      release = r
    })
    faux.setResponses([
      async () => {
        await gate
        return fauxAssistantMessage(fauxText('unreached'))
      },
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const model = models.getModels()[0]
    if (!model) throw new Error('no faux model')
    const harness = await openMultiDurableHarness({
      storage: new MemoryStorage(),
      models,
      tools: false,
      codemode: false,
      subagents: false,
      useLocalDaemon: false,
    })
    try {
      const conv = await harness.createConversation({
        cwd: ws,
        model: { provider: model.provider, modelId: model.id },
      })
      const a: { type?: string; aborted?: boolean }[] = []
      const b: { type?: string; aborted?: boolean }[] = []
      await harness.subscribeEvents(conv.conversationId, (e) => a.push(e))
      await harness.subscribeEvents(conv.conversationId, (e) => b.push(e))

      const prompting = harness.prompt(conv.conversationId, 'hi').catch(() => undefined)
      await vi.waitFor(() => {
        expect(a.some((e) => e.type === 'agent_start')).toBe(true)
        expect(b.some((e) => e.type === 'agent_start')).toBe(true)
      })
      const aborting = harness.abort(conv.conversationId).catch(() => undefined)
      release?.()
      await Promise.all([aborting, prompting])
      await vi.waitFor(() => {
        expect(a.some((e) => e.type === 'agent_settled')).toBe(true)
        expect(b.some((e) => e.type === 'agent_settled')).toBe(true)
      })
      // With a shared consume-once flag the second subscription's settle would
      // report aborted: false ("Agent complete" instead of "Agent stopped").
      expect(a.find((e) => e.type === 'agent_settled')?.aborted).toBe(true)
      expect(b.find((e) => e.type === 'agent_settled')?.aborted).toBe(true)
    } finally {
      release?.()
      await harness.close()
    }
  })

  it('streams OpenPiConversationView chord/delta patches, supports loadOlderEntries, and only exports explicitly', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mh-view-'))
    dirs.push(ws)

    const faux = fauxProvider()
    faux.setResponses([
      fauxAssistantMessage(fauxText('first-answer')),
      fauxAssistantMessage(fauxText('second-answer')),
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const model = models.getModels()[0]
    expect(model).toBeDefined()
    if (!model) return
    const modelRef = { provider: model.provider, modelId: model.id }

    const harness = await openMultiDurableHarness({
      storage: new MemoryStorage(),
      models,
      tools: false,
      codemode: false,
      subagents: false,
      useLocalDaemon: false,
    })

    try {
      const conv = await harness.createConversation({ cwd: ws, model: modelRef })
      const patches: ConversationViewPatch[] = []
      const client = createConversationViewClient()
      const unsub = await harness.subscribeView(
        conv.conversationId,
        () => ({
          sessionId: `durable-${conv.conversationId}`,
          sessionName: 'Test Thread',
          cwd: ws,
          model: { provider: modelRef.provider, modelId: modelRef.modelId },
          thinkingLevel: 'off',
        }),
        (patch) => {
          patches.push(patch)
          client.apply(JSON.parse(JSON.stringify(patch)) as ConversationViewPatch)
        },
        { flushMs: 0 }
      )

      try {
        expect(patches.length).toBeGreaterThanOrEqual(1)
        expect(patches[0]?.isBase).toBe(true)

        await harness.prompt(conv.conversationId, 'turn 1')
        await harness.setSessionName(conv.conversationId, 'Renamed Thread')
        await harness.prompt(conv.conversationId, 'turn 2')

        const view = client.current
        expect(view?.conversationId).toBe(conv.conversationId)
        expect(view?.entries.some((e) => e.role === 'assistant')).toBe(true)

        const stats = await harness.stats(conv.conversationId)
        expect(stats.sessionName).toBe('Renamed Thread')
        expect(stats.lastAssistantText).toBe('second-answer')

        const lastEntryId = view?.entries.at(-1)?.id ?? 2
        const older = await harness.loadOlderEntries(conv.conversationId, lastEntryId, 2)
        expect(older.entries.length).toBeGreaterThan(0)
        expect(older.entries.every((e) => e.id < lastEntryId)).toBe(true)

        // Forking by decimal EntryRecord.id (emitted by OpenPiConversationView / history adapter) succeeds.
        const firstUserEntry = view?.entries.find((e) => e.role === 'user')
        expect(firstUserEntry).toBeDefined()
        if (firstUserEntry) {
          const forkedId = await harness.fork(conv.conversationId, String(firstUserEntry.id), {
            sessionId: `durable-${conv.conversationId}`,
            cwd: ws,
            startedAt: new Date().toISOString(),
          })
          expect(forkedId).not.toBe(conv.conversationId)
          // Usage stats are isolated per conversation (fresh fork starts at 0 usage).
          const forkedStats = await harness.stats(forkedId)
          expect(forkedStats.inputTokens).toBe(0)
        }

        // Snapshot beforeEntryId is exclusive so loadOlderEntries never skips the boundary entry.
        const smallSnap = await harness.getConversationSnapshot(
          conv.conversationId,
          {
            sessionId: `durable-${conv.conversationId}`,
            sessionName: 'Renamed Thread',
            cwd: ws,
            model: { provider: modelRef.provider, modelId: modelRef.modelId },
            thinkingLevel: 'off',
          },
          2
        )
        if (smallSnap.hasMoreBefore && smallSnap.beforeEntryId !== null) {
          const prevPage = await harness.loadOlderEntries(
            conv.conversationId,
            smallSnap.beforeEntryId,
            10
          )
          const combinedIds = [
            ...prevPage.entries.map((e) => e.id),
            ...smallSnap.entries.map((e) => e.id),
          ]
          const fullIds = (view?.entries ?? []).map((e) => e.id)
          expect(combinedIds).toEqual(fullIds)
        }

        // No automatic JSONL files were written in workspace; explicit export works on demand.
        const exportPath = path.join(ws, 'explicit-export.jsonl')
        expect(fs.existsSync(exportPath)).toBe(false)
        await harness.exportSession(conv.conversationId, exportPath, {
          sessionId: `durable-${conv.conversationId}`,
          cwd: ws,
          startedAt: new Date().toISOString(),
        })
        expect(fs.existsSync(exportPath)).toBe(true)
        expect(fs.readFileSync(exportPath, 'utf-8')).toContain('second-answer')
      } finally {
        await unsub()
      }
    } finally {
      await harness.close()
    }
  })
})
