import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { createRegistry } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it } from 'vitest'
import { createWorkspaceMcpController } from '../electron/pi/durable/mcpWiring'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'

const FIXTURE = path.resolve(__dirname, 'fixtures/mcp-stdio-server.js')
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function writeProjectMcp(ws: string, serverName: string): void {
  fs.mkdirSync(path.join(ws, '.pi'), { recursive: true })
  fs.writeFileSync(
    path.join(ws, '.pi', 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        [serverName]: { command: process.execPath, args: [FIXTURE] },
      },
    })
  )
}

describe('multi-workspace MCP isolation & pure read-only readSessionTrajectory', () => {
  it('keeps Workspace A MCP server alive when Workspace B syncs and isolates foreign extensions', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-ws-mcp-')))
    dirs.push(root)
    const agentDir = path.join(root, 'agent')
    const wsA = path.join(root, 'ws-a')
    const wsB = path.join(root, 'ws-b')
    fs.mkdirSync(agentDir, { recursive: true })
    writeProjectMcp(wsA, 'srvA')
    writeProjectMcp(wsB, 'srvB')

    const registry = createRegistry()
    const ctrl = createWorkspaceMcpController({
      registry,
      userAgentDir: agentDir,
      toolsEnabled: true,
      isTrusted: () => true,
      localWorkspaceOf: (cwd) => cwd ?? '',
      warnedUntrusted: new Set(),
      diagnostics: [],
    })
    try {
      await ctrl.sync(wsA)
      await ctrl.sync(wsB)

      const foreignForA = ctrl.foreignExtensionsFor(wsA)
      const foreignForB = ctrl.foreignExtensionsFor(wsB)
      expect(foreignForA.some((n) => n.includes('srvB'))).toBe(true)
      expect(foreignForA.some((n) => n.includes('srvA'))).toBe(false)
      expect(foreignForB.some((n) => n.includes('srvA'))).toBe(true)
      expect(foreignForB.some((n) => n.includes('srvB'))).toBe(false)

      // Both workspace extensions remain installed concurrently (opening B did not kill A).
      const installed = registry
        .snapshot()
        .installed()
        .map((e) => e.name)
      expect(installed.some((n) => n.includes('srvA'))).toBe(true)
      expect(installed.some((n) => n.includes('srvB'))).toBe(true)
    } finally {
      await ctrl.close()
    }
  })

  it('readSessionTrajectory is pure read-only: does not track conversation or call harness.resume()', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-ro-traj-')))
    dirs.push(root)
    const dbPath = path.join(root, 'openpi.sqlite')
    const ws = path.join(root, 'ws')
    fs.mkdirSync(ws, { recursive: true })

    const faux = fauxProvider()
    faux.setResponses([fauxAssistantMessage([fauxText('hello trajectory')])])
    const models = createModels()
    models.setProvider(faux.provider)
    const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }

    const db1 = await openUnifiedDatabase(dbPath)
    const h1 = await openMultiDurableHarness({
      storage: db1.storage,
      models,
      useLocalDaemon: false,
      codemode: false,
      subagents: false,
    })
    const created = await h1.createConversation({ cwd: ws, model: modelRef })
    await h1.prompt(created.conversationId, 'hi', 'req-ro-1')
    await h1.close()
    await db1.close()

    // Reopen fresh harness: readSessionTrajectory must NOT open/track the conversation.
    const db2 = await openUnifiedDatabase(dbPath)
    const h2 = await openMultiDurableHarness({
      storage: db2.storage,
      models,
      useLocalDaemon: false,
      codemode: false,
      subagents: false,
    })
    try {
      expect(h2.hasConversation(created.conversationId)).toBe(false)
      const traj = await h2.readSessionTrajectory(
        created.conversationId,
        `durable://${created.conversationId}`,
        {
          sessionId: `durable-${created.conversationId}`,
          cwd: ws,
          startedAt: new Date().toISOString(),
        }
      )
      expect(traj.rows.length).toBeGreaterThan(0)
      expect(h2.hasConversation(created.conversationId)).toBe(false)
    } finally {
      await h2.close()
      await db2.close()
    }
  })
})
