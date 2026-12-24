import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildDaemonRpcDispatcher } from '../daemon/rpc'
import { createDaemonUiEventController } from '../daemon/runtimeUiEvents'
import { GateRegistry } from '../server/remote/gates'
import { openPermissionStore } from '../server/services/permissionStore'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import { createNotificationStore } from '../server/session/notificationStore'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { diagnosticsBundleSchema, networkProxyStatusSchema } from '../src/lib/ipc'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

async function setupDispatcher() {
  const dataDir = makeTempDir('openpi-res-data-')
  const agentDir = makeTempDir('openpi-res-agent-')
  const wsDir = makeTempDir('openpi-res-ws-')
  const db = await openNodeSqliteDatabase(':memory:')
  await db.exec('PRAGMA foreign_keys = ON')
  const sessionIndex = await SessionIndexStore.open(db)
  await sessionIndex.upsertWorkspace(wsDir)
  const permissionStore = await openPermissionStore(db, sessionIndex)
  const notificationStore = createNotificationStore(db)

  mkdirSync(path.join(agentDir, 'agents'), { recursive: true })
  writeFileSync(
    path.join(agentDir, 'agents', 'user-preset.md'),
    '---\nname: user-helper\ndescription: User helper preset\n---\nHelp.\n'
  )
  mkdirSync(path.join(wsDir, '.pi', 'agents'), { recursive: true })
  writeFileSync(
    path.join(wsDir, '.pi', 'agents', 'proj-agent.md'),
    '---\nname: proj-helper\ndescription: Project helper\n---\nProject.\n'
  )
  const piTaskDir = path.join(agentDir, 'npm', 'node_modules', '@heyhuynhgiabuu', 'pi-task')
  mkdirSync(path.join(piTaskDir, 'dist'), { recursive: true })
  writeFileSync(
    path.join(piTaskDir, 'package.json'),
    JSON.stringify({ name: '@heyhuynhgiabuu/pi-task', type: 'module' })
  )
  writeFileSync(
    path.join(piTaskDir, 'dist', 'helpers.js'),
    `export function discoverAgents(cwd) {
      return {
        agents: [
          { name: 'user-helper', description: 'User', source: 'user', path: cwd + '/user.md' },
          { name: 'proj-helper', description: 'Proj', source: 'project', path: cwd + '/proj.md' },
        ],
      }
    }\n`
  )
  writeFileSync(
    path.join(agentDir, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        oauth_docs: { type: 'http', url: 'https://docs.example.test/mcp' },
      },
    })
  )

  let controlEnabled = false
  const oauthStatuses = new Map([['https://docs.example.test/mcp', 'signed_in' as const]])
  const fakeHost = {
    egressProxy: { isEnabled: () => false },
    getMcpOAuth: vi.fn(async () => ({
      listStatuses: vi.fn(async () => oauthStatuses),
    })),
    providers: {
      listPromptTemplates: vi.fn(() => [{ name: 'review', description: 'Review code' }]),
      listSkills: vi.fn(() => [
        { name: 'lint', description: 'Lint skill', path: '/s', scope: 'user', tags: [] },
      ]),
      readSkillFile: vi.fn((p: string) => (p === 'SKILL.md' ? '# Lint' : null)),
    },
  }

  const rpc = buildDaemonRpcDispatcher({
    agentDir,
    dataDir,
    version: '0.11.1',
    sessionIndex,
    permissionStore,
    notificationStore,
    // SAFETY: fake host implements only the methods exercised by these RPC routes.
    host: fakeHost as unknown as DurableMainHost,
    uiEvents: createDaemonUiEventController(new GateRegistry()),
    isControlEnabled: () => controlEnabled,
    resolveDeviceRole: async () => 'owner',
    onSessionIndexChanged: () => undefined,
    onNotificationsChanged: async () => undefined,
    onPermissionsChanged: () => undefined,
    isConversationAuthorized: async () => false,
  })

  return {
    rpc,
    dataDir,
    agentDir,
    wsDir,
    sessionIndex,
    fakeHost,
    setControl: (next: boolean) => {
      controlEnabled = next
    },
    close: () => db.close(),
  }
}

describe('daemon resource, trust, diagnostics, changelog, and customizations RPCs', () => {
  it('serves skills, prompt templates, taskAgents from daemon agentDir, and trust-gated subagent presets', async () => {
    const ctx = await setupDispatcher()
    try {
      const prompts = await ctx.rpc.dispatch(
        'resources.listPromptTemplates',
        { cwd: ctx.wsDir },
        { deviceId: 1 }
      )
      expect(prompts.status).toBe(200)
      expect(prompts.body).toEqual({
        ok: true,
        data: [{ name: 'review', description: 'Review code' }],
      })

      const skills = await ctx.rpc.dispatch(
        'resources.listSkills',
        { cwd: ctx.wsDir },
        { deviceId: 1 }
      )
      expect(skills.status).toBe(200)
      expect(ctx.fakeHost.providers.listSkills).toHaveBeenCalledWith(ctx.wsDir)

      const skillDoc = await ctx.rpc.dispatch(
        'resources.readSkillFile',
        { path: 'SKILL.md', cwd: ctx.wsDir },
        { deviceId: 1 }
      )
      expect(skillDoc.status).toBe(200)
      expect(skillDoc.body).toEqual({ ok: true, data: '# Lint' })

      const taskAgents = await ctx.rpc.dispatch(
        'resources.getTaskAgents',
        { cwd: ctx.wsDir },
        { deviceId: 1 }
      )
      expect(taskAgents.status).toBe(200)
      const taskNames = (taskAgents.body as { data: Array<{ name: string }> }).data.map(
        (a) => a.name
      )
      expect(taskNames).toContain('user-helper')
      expect(taskNames).toContain('proj-helper')

      const untrustedPresets = await ctx.rpc.dispatch(
        'resources.listSubagentPresets',
        { cwd: ctx.wsDir },
        { deviceId: 1 }
      )
      expect(untrustedPresets.status).toBe(200)
      const untrustedNames = (untrustedPresets.body as { data: Array<{ name: string }> }).data.map(
        (p) => p.name
      )
      expect(untrustedNames).toContain('user-helper')
      expect(untrustedNames).not.toContain('proj-helper')

      await ctx.sessionIndex.setWorkspaceTrust(ctx.wsDir, true)
      const trustedPresets = await ctx.rpc.dispatch(
        'resources.listSubagentPresets',
        { cwd: ctx.wsDir },
        { deviceId: 1 }
      )
      const trustedNames = (trustedPresets.body as { data: Array<{ name: string }> }).data.map(
        (p) => p.name
      )
      expect(trustedNames).toContain('proj-helper')
    } finally {
      await ctx.close()
    }
  })

  it('enforces controlEnabled on defaultProjectTrust writes and serves redacted diagnostics + changelog', async () => {
    const ctx = await setupDispatcher()
    try {
      const initial = await ctx.rpc.dispatch('settings.getDefaultProjectTrust', {}, { deviceId: 1 })
      expect(initial).toEqual({ status: 200, body: { ok: true, data: 'ask' } })

      const blocked = await ctx.rpc.dispatch(
        'settings.setDefaultProjectTrust',
        { defaultProjectTrust: 'never' },
        { deviceId: 1 }
      )
      expect(blocked.status).toBe(403)

      ctx.setControl(true)
      const updated = await ctx.rpc.dispatch(
        'settings.setDefaultProjectTrust',
        { defaultProjectTrust: 'never' },
        { deviceId: 1 }
      )
      expect(updated.status).toBe(200)
      const readBack = await ctx.rpc.dispatch(
        'settings.getDefaultProjectTrust',
        {},
        { deviceId: 1 }
      )
      expect(readBack).toEqual({ status: 200, body: { ok: true, data: 'never' } })

      const changelog = await ctx.rpc.dispatch('app.getChangelog', {}, { deviceId: 1 })
      expect(changelog.status).toBe(200)
      expect(typeof (changelog.body as { data: unknown }).data).toBe('string')

      const prevHttpProxy = process.env.HTTP_PROXY
      const prevNoProxy = process.env.NO_PROXY
      process.env.HTTP_PROXY = 'http://proxy.internal.corp:8080'
      process.env.NO_PROXY = 'corp.internal,10.0.0.0/8'
      let proxyRes
      try {
        proxyRes = await ctx.rpc.dispatch('diagnostics.getNetworkProxyStatus', {}, { deviceId: 1 })
      } finally {
        if (prevHttpProxy === undefined) delete process.env.HTTP_PROXY
        else process.env.HTTP_PROXY = prevHttpProxy
        if (prevNoProxy === undefined) delete process.env.NO_PROXY
        else process.env.NO_PROXY = prevNoProxy
      }
      expect(proxyRes.status).toBe(200)
      const parsedProxy = networkProxyStatusSchema.parse((proxyRes.body as { data: unknown }).data)
      expect(parsedProxy.proxyRules).toBe('[REDACTED]')
      expect(parsedProxy.proxyBypassRules).toBe('[REDACTED]')
      expect(JSON.stringify(parsedProxy)).not.toContain('proxy.internal.corp')
      expect(
        (await ctx.rpc.dispatch('diagnostics.getBundle', { cwd: '/unregistered' }, { deviceId: 1 }))
          .status
      ).toBe(403)

      const bundleRes = await ctx.rpc.dispatch(
        'diagnostics.getBundle',
        { cwd: ctx.wsDir },
        { deviceId: 1 }
      )
      expect(bundleRes.status).toBe(200)
      const parsed = diagnosticsBundleSchema.parse((bundleRes.body as { data: unknown }).data)
      expect(parsed.runtime.electron).toBeUndefined()
      expect(JSON.stringify(parsed)).not.toContain(ctx.dataDir)
      expect(JSON.stringify(parsed)).not.toContain(ctx.agentDir)
      expect(JSON.stringify(parsed)).not.toContain(ctx.wsDir)
      expect(parsed.notes.join(' ')).not.toContain('Electron main')
    } finally {
      await ctx.close()
    }
  })

  it('includes mcp oauthStatuses in customizations.list and handles remote workspace keys cleanly', async () => {
    const ctx = await setupDispatcher()
    try {
      const custRes = await ctx.rpc.dispatch('customizations.list', {}, { deviceId: 1 })
      expect(custRes.status).toBe(200)
      const servers = (
        custRes.body as {
          data: { mcpStatus?: { servers: Array<{ name: string; oauthStatus?: string }> } }
        }
      ).data.mcpStatus?.servers
      expect(servers?.find((s) => s.name === 'oauth_docs')?.oauthStatus).toBe('signed_in')

      const remoteCwd = 'ssh://target-1/srv/app'
      const call = (m: string, body: Record<string, unknown> = {}) =>
        ctx.rpc.dispatch(m, body, { deviceId: 1 })
      expect((await call('customizations.list', { cwd: remoteCwd })).status).toBe(200)
      expect((await call('resources.listSkills', { cwd: remoteCwd })).status).toBe(200)
      expect(ctx.fakeHost.providers.listSkills).toHaveBeenLastCalledWith(undefined)
      expect(await call('resources.getTaskAgents', { cwd: remoteCwd })).toEqual({
        status: 200,
        body: { ok: true, data: [] },
      })
      expect((await call('diagnostics.getBundle', { cwd: remoteCwd })).status).toBe(200)
    } finally {
      await ctx.close()
    }
  })
})
