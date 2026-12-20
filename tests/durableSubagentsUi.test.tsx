import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { fireEvent, render } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import { syncDurableSessionRow } from '../electron/session/durableMainLifecycle'
import { authorizeDurableSubagent } from '../electron/session/durableSubagentAuth'
import { durableSessionPath } from '../electron/session/durablePath'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import { createConversationViewClient } from '../src/lib/conversationViewClient'
import { SubagentsBar } from '../src/components/SubagentsBar'
import { SubagentToolRow } from '../src/components/conversation/SubagentToolRow'
import { SidePanelHeader } from '../src/components/workbench/SidePanelHeader'
import type { OpenPiConversationView, OpenPiSubagentNode } from '../src/lib/ipc'
import type { ToolCard } from '../src/types/session'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('durable native subagents backend & Invariant #4 auth', () => {
  it('emits tool details, enriches view.subagents via SubagentRegistryDoc, enforces Invariant #4 auth, and stops cleanly', async () => {
    const dir = makeTempDir('openpi-subagent-ui-')
    const workspace = makeTempDir('openpi-ws-')
    const dbPath = path.join(dir, 'openpi.sqlite')
    const faux = fauxProvider()
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('tool_search', { query: 'subagent' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage(
        [fauxToolCall('subagent_spawn', { name: 'researcher', task: 'check files' })],
        { stopReason: 'toolUse' }
      ),
      fauxAssistantMessage('child finished'),
      fauxAssistantMessage('parent done'),
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const model = { provider: faux.provider.id, modelId: faux.models[0].id }

    const unified = await openUnifiedDatabase(dbPath)
    const index = await SessionIndexStore.open(unified.db)
    const harness = await openMultiDurableHarness({
      storage: unified.storage,
      models,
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

      // Subscribe BEFORE spawning to prove lazy `watchDoc(SubagentRegistryDoc)` catches first creation.
      const liveClient = createConversationViewClient()
      const liveViews: OpenPiConversationView[] = []
      const stopLive = await harness.subscribeView(
        parentId,
        () => ({
          sessionId: `durable-${parentId}`,
          sessionName: 'Parent session',
          cwd: workspace,
          model: null,
          thinkingLevel: 'medium',
        }),
        (patch) => {
          liveViews.push(liveClient.apply(patch))
        },
        { flushMs: 0 }
      )
      await harness.prompt(parentId, 'spawn researcher')
      await harness.waitIdle()
      await new Promise((resolve) => setTimeout(resolve, 25))
      await stopLive()

      const liveAnchor = liveViews.at(-1)?.subagents.find((s) => s.name === 'researcher')
      expect(liveAnchor).toBeDefined()
      expect(typeof liveAnchor?.startedAt).toBe('number')

      const view: OpenPiConversationView = await harness.getConversationSnapshot(parentId, {
        sessionId: `durable-${parentId}`,
        sessionName: 'Parent session',
        cwd: workspace,
        model: null,
        thinkingLevel: 'medium',
      })

      // Tool result entry persists `details` with conversationId + name.
      const spawnResult = view.entries.find(
        (e) => e.role === 'toolResult' && e.toolName === 'subagent_spawn'
      )
      expect(spawnResult, JSON.stringify(view.entries)).toBeDefined()
      expect(spawnResult?.details).toMatchObject({ name: 'researcher', status: 'started' })
      const childConvId = (spawnResult?.details as { conversationId?: number } | undefined)
        ?.conversationId
      expect(typeof childConvId).toBe('number')
      if (typeof childConvId !== 'number') throw new Error('missing childConvId')

      // SubagentRegistryDoc enriches view.subagents with name & startedAt.
      const anchorNode = view.subagents.find((s) => s.name === 'researcher')
      expect(anchorNode).toBeDefined()
      expect(anchorNode?.childConversationIds).toContain(childConvId)
      expect(anchorNode?.background).toBe(true)
      expect(typeof anchorNode?.startedAt).toBe('number')

      // Strict Invariant #4: child is NOT in sessions_index, authorized only via ancestry.
      expect(index.isAuthorizedDurableSession(durableSessionPath(childConvId))).toBe(false)
      const auth = await authorizeDurableSubagent(childConvId, harness, index, workspace)
      expect(auth).toMatchObject({ rootConversationId: parentId, cwd: workspace })
      expect(auth?.ownerTaskId).toBeGreaterThan(0)

      // Opening child must NOT insert a row into `sessions` (skip sync when ownerTaskId !== null).
      await syncDurableSessionRow(
        {
          conversationId: childConvId,
          rootConversationId: parentId,
          ownerTaskId: auth?.ownerTaskId ?? 1,
          sessionId: `durable-${childConvId}`,
          cwd: workspace,
          startedAt: new Date().toISOString(),
          sessionName: null,
          model: null,
          thinkingLevel: 'medium',
          thinkingLevels: [],
          streaming: false,
        },
        async () => harness,
        index
      )
      const listed = await index.listSessions({}, null, workspace)
      expect(listed.map((s) => s.path)).toEqual([durableSessionPath(parentId)])

      // Stopping background subagent via harness.stopSubagent marks it stopped and removes from active tray.
      const stopResult = await harness.stopSubagent(parentId, { name: 'researcher' })
      expect(stopResult).toEqual({ stopped: true, name: 'researcher', conversationId: childConvId })
      await harness.waitIdle()

      const afterStop = await harness.getConversationSnapshot(parentId, {
        sessionId: `durable-${parentId}`,
        sessionName: 'Parent session',
        cwd: workspace,
        model: null,
        thinkingLevel: 'medium',
      })
      expect(afterStop.subagents.find((s) => s.name === 'researcher')).toBeUndefined()

      // Deleting parent denies child subagent authorization immediately.
      await index.markDurableSessionsDeleted(
        [durableSessionPath(parentId)],
        new Date().toISOString()
      )
      expect(await authorizeDurableSubagent(childConvId, harness, index, workspace)).toBeNull()
    } finally {
      await harness.close()
      await unified.close()
    }
  }, 20_000)
})

describe('SubagentsBar & SubagentToolRow UI', () => {
  it('renders compact SubagentsBar pill + popover and wires Open and Stop callbacks', async () => {
    const onOpen = vi.fn()
    const onStop = vi.fn().mockResolvedValue(undefined)
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    const node: OpenPiSubagentNode = {
      taskId: 7,
      kind: 'openpi.subagent.anchor',
      conversationId: 1,
      childConversationIds: [42],
      status: 'sleeping',
      background: true,
      abortRequested: false,
      name: 'researcher',
      preset: 'explore',
      childStatus: 'running',
      startedAt: Date.now() - 5_000,
    }

    const { getByRole, getByText } = render(() => (
      <SubagentsBar subagents={[node]} onOpenSubagent={onOpen} onStopSubagent={onStop} />
    ))
    fireEvent.click(getByRole('button', { name: /Researcher · running/i }))
    flush()
    fireEvent.click(getByText('Researcher'))
    expect(onOpen).toHaveBeenCalledWith(42)

    fireEvent.click(getByRole('button', { name: /Researcher · running/i }))
    flush()
    fireEvent.click(getByRole('button', { name: /Stop Researcher/i }))
    expect(onStop).toHaveBeenCalledWith({ childConversationId: 42 })
  })

  it('renders Antigravity SubagentToolRow for subagent_spawn with 1-click Open and Stop', () => {
    const onOpen = vi.fn()
    const onCancel = vi.fn().mockResolvedValue(undefined)
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    const card: ToolCard = {
      toolCallId: 'call-1',
      toolName: 'subagent_spawn',
      args: { name: 'builder', task: 'run tests' },
      details: { name: 'builder', conversationId: 99, status: 'started' },
      output: 'Spawned background subagent "builder"',
      streaming: false,
      isError: false,
    }

    const { getByRole, queryByText } = render(() => (
      <SubagentToolRow card={card} onOpenSubSession={onOpen} onCancelTask={onCancel} />
    ))
    expect(queryByText(/conv #99/)).toBeNull()
    fireEvent.click(getByRole('button', { name: /Started/i }))
    expect(onOpen).toHaveBeenCalledWith('durable://99')
    fireEvent.click(getByRole('button', { name: /Stop builder/i }))
    expect(onCancel).toHaveBeenCalledWith('durable-subagent:id:99')
  })

  it('renders Toggle subagents list button inside SidePanelHeader tab actions', () => {
    const onToggleRail = vi.fn()
    const { getByRole } = render(() => (
      <SidePanelHeader
        files={['openpi-subagent://101']}
        activeIndex={0}
        expanded={false}
        showSubagentRailToggle={true}
        subagentRailOpen={false}
        onSelect={vi.fn()}
        onCloseTab={vi.fn()}
        onNewTab={vi.fn()}
        onToggleExpanded={vi.fn()}
        onToggleSubagentRail={onToggleRail}
        onCloseSidePanel={vi.fn()}
      />
    ))
    fireEvent.click(getByRole('button', { name: 'Toggle subagents list' }))
    expect(onToggleRail).toHaveBeenCalledTimes(1)
  })
})
