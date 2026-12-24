import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { vi } from 'vitest'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { buildMcpRpcMethods } from '../daemon/rpc/mcpMethods'
import { createDaemonMcpOAuthController } from '../daemon/rpc/mcpOAuthController'
import type { CredentialCipher } from '../server/services/credentials/credentialStore'
import { McpOAuthManager } from '../server/services/mcpOAuthManager'
import { McpOAuthStore } from '../server/services/mcpOAuthStore'
import { openPermissionStore } from '../server/services/permissionStore'
import { openUnifiedDatabase, type UnifiedDatabase } from '../server/services/unifiedDb'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import { createNotificationStore } from '../server/session/notificationStore'
import { SessionIndexStore } from '../server/session/sessionIndex'

function makeCipher(): CredentialCipher {
  return {
    isAvailable: async () => true,
    encrypt: async (s) => Buffer.from(s, 'utf-8'),
    decrypt: async (b) => b.toString('utf-8'),
  }
}

export async function setupMcpOAuthTestEnv() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mcpoauth-')))
  const agentDir = path.join(root, 'agent')
  fs.mkdirSync(agentDir, { recursive: true })
  const servers: Record<string, unknown> = {
    docs: { type: 'http', url: 'https://docs.example.test/mcp' },
    docs_alias: { type: 'http', url: 'https://docs.example.test/mcp' },
  }
  for (let i = 0; i < 10; i += 1) {
    servers[`s${i}`] = { type: 'http', url: `https://s${i}.example.test/mcp` }
  }
  fs.writeFileSync(path.join(agentDir, 'mcp.json'), JSON.stringify({ mcpServers: servers }))
  const unifiedDb: UnifiedDatabase = await openUnifiedDatabase(path.join(root, 'coca.sqlite'))
  const sessionIndex = await SessionIndexStore.open(unifiedDb.db)
  const permissionStore = await openPermissionStore(unifiedDb.db, sessionIndex)
  const notificationStore = createNotificationStore(unifiedDb.db)
  const store = await McpOAuthStore.open(unifiedDb.db, makeCipher())
  const manager = new McpOAuthManager(store)
  const reloadMcp = vi.fn<() => Promise<void>>(async () => undefined)
  const sentEvents: Array<{ deviceId: number; type: string; data: unknown }> = []
  const audits: string[] = []
  const connected = new Set<number>([1, 2, 3, 4])
  const host = {
    getMcpOAuth: async () => manager,
    reloadMcp,
  } as unknown as DurableMainHost
  const controller = createDaemonMcpOAuthController({
    agentDir,
    dataDir: root,
    sessionIndex,
    host,
    hub: {
      hasGlobalDeviceClient: (id) => connected.has(id),
      sendToDevice: (deviceId, type, data) => sentEvents.push({ deviceId, type, data }),
    },
    onAudit: (line) => audits.push(line),
  })
  const mcpMethods = buildMcpRpcMethods({
    agentDir,
    dataDir: root,
    sessionIndex,
    permissionStore,
    notificationStore,
    host,
    onNotificationsChanged: async () => undefined,
    onPermissionsChanged: () => undefined,
    onAudit: (line) => audits.push(line),
  })
  const rpc = createRpcDispatcher({
    methods: new Map([...mcpMethods, ...controller.methods]),
    isControlEnabled: () => true,
    resolveDeviceRole: async () => 'owner',
  })
  const close = async () => {
    controller.close()
    await manager.close()
    await unifiedDb.close()
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
  return { root, manager, controller, rpc, reloadMcp, sentEvents, audits, connected, close }
}
