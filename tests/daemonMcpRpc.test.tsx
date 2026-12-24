import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { buildMcpRpcMethods } from '../daemon/rpc/mcpMethods'
import { openPermissionStore } from '../server/services/permissionStore'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import { createNotificationStore } from '../server/session/notificationStore'
import { SessionIndexStore } from '../server/session/sessionIndex'
import { McpStatusSection } from '../src/components/customizations/McpStatusSection'
import { scrubStdioCommand } from '../src/lib/mcpStdioScrub'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import type { McpBuiltinStatus } from '../src/lib/ipc'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

const originalOpenpi = (window as unknown as { openpi?: unknown }).openpi

afterEach(() => {
  resetRuntimeCapabilities()
  ;(window as unknown as { openpi?: unknown }).openpi = originalOpenpi
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

describe('daemon MCP RPCs & Web stdio confirmation / OAuth guard', () => {
  it('enforces controlEnabled, writes audit lines with server/transport/deviceId, and cancels sign-in on disable/remove', async () => {
    const dataDir = makeTempDir('openpi-mcp-data-')
    const agentDir = makeTempDir('openpi-mcp-agent-')
    const db = await openNodeSqliteDatabase(':memory:')
    const sessionIndex = await SessionIndexStore.open(db)
    const permissionStore = await openPermissionStore(db, sessionIndex)
    const notificationStore = createNotificationStore(db)
    const audits: string[] = []
    const cancelSignIn = vi.fn()
    const cancelSignInAndWait = vi.fn(async () => undefined)
    const hasOtherOwnerByServerName = vi.fn(() => false)
    const getInFlightOwnerByCanonicalUrl = vi.fn(() => undefined)
    const resolveCanonicalUrl = vi.fn(() => null)
    const signOut = vi.fn(async () => ({ ok: true as const }))
    const reloadMcp = vi.fn(async () => undefined)
    let controlEnabled = false

    const methods = buildMcpRpcMethods({
      agentDir,
      dataDir,
      sessionIndex,
      permissionStore,
      notificationStore,
      host: {
        reloadMcp,
        getMcpOAuth: async () => ({
          cancelSignIn,
          cancelSignInAndWait,
          hasOtherOwnerByServerName,
          getInFlightOwnerByCanonicalUrl,
          resolveCanonicalUrl,
          signOut,
        }),
      } as unknown as DurableMainHost,
      onNotificationsChanged: async () => undefined,
      onPermissionsChanged: () => undefined,
      onAudit: (line) => audits.push(line),
    })
    const rpc = createRpcDispatcher({
      methods: new Map(methods),
      isControlEnabled: () => controlEnabled,
      resolveDeviceRole: async () => 'owner',
    })

    try {
      expect(
        (
          await rpc.dispatch(
            'mcp.saveServer',
            { name: 'local', transport: 'stdio', command: 'npx' },
            { deviceId: 7 }
          )
        ).status
      ).toBe(403)

      controlEnabled = true
      expect(
        (
          await rpc.dispatch(
            'mcp.saveServer',
            {
              name: 'local',
              transport: 'stdio',
              command: 'npx',
              args: [
                '-y',
                'srv',
                '--token',
                'tok123',
                '--github-token',
                'ghflagspace999',
                '--auth-key',
                'k1secret',
                '--github-token=ghflag999',
                'TOKEN=baretok999',
                'SECRET=baresec999',
                'PASSWORD="my secret"',
                'GITHUB_TOKEN=ghp_1234567890',
              ],
              cwd: '/tmp/mcp-dir',
            },
            { deviceId: 7 }
          )
        ).status
      ).toBe(200)
      expect(
        audits.some(
          (a) => a.includes('server="local"') && a.includes('transport=stdio') && a.includes('#7')
        )
      ).toBe(true)

      const confirmInfo = await rpc.dispatch(
        'mcp.getStdioConfirmInfo',
        { name: 'local' },
        { deviceId: 7 }
      )
      expect(confirmInfo.status).toBe(200)
      const confirmData = (confirmInfo.body as { data: { command: string; cwd?: string } }).data
      for (const secret of [
        'tok123',
        'ghflagspace999',
        'k1secret',
        'ghflag999',
        'baretok999',
        'baresec999',
        'my secret',
        'ghp_1234567890',
      ]) {
        expect(confirmData.command).not.toContain(secret)
      }
      expect(scrubStdioCommand('npx', ['--token=line1\nline2'])).toBe('npx --token=[REDACTED]')
      expect(confirmData.command).toContain('[REDACTED]')
      expect(confirmData.cwd).toBe('/tmp/mcp-dir')

      expect((await rpc.dispatch('mcp.reload', {}, { deviceId: 7 })).status).toBe(200)
      expect(
        (await rpc.dispatch('mcp.signOut', { name: 'local', cwd: '/outside' }, { deviceId: 7 }))
          .status
      ).toBe(403)
      expect(
        (
          await rpc.dispatch(
            'mcp.signOut',
            { name: 'local', cwd: 'ssh://t1/srv/app' },
            { deviceId: 7 }
          )
        ).status
      ).toBe(200)
      expect(audits.some((a) => a.includes('signOut server="local" ok=true'))).toBe(true)

      signOut.mockResolvedValueOnce({ ok: false } as unknown as { ok: true })
      expect((await rpc.dispatch('mcp.signOut', { name: 'local' }, { deviceId: 7 })).status).toBe(
        200
      )
      expect(audits.some((a) => a.includes('signOut server="local" ok=false'))).toBe(true)

      expect(
        (await rpc.dispatch('mcp.updateServer', { name: 'local', enabled: false }, { deviceId: 7 }))
          .status
      ).toBe(200)
      expect(
        audits.some((a) => a.includes('update server="local"') && a.includes('transport=stdio'))
      ).toBe(true)
      expect(cancelSignInAndWait).toHaveBeenCalledWith('local')

      expect(
        (await rpc.dispatch('mcp.removeServer', { name: 'local' }, { deviceId: 7 })).status
      ).toBe(200)
      expect(cancelSignInAndWait).toHaveBeenCalledTimes(2)
      expect(reloadMcp).toHaveBeenCalledWith({ forceWorkspaces: true })
      expect(reloadMcp).toHaveBeenCalledTimes(4)
    } finally {
      await db.close()
    }
  })

  it('requires confirmation modal in Web mode for adding/enabling stdio servers and enables OAuth controls', async () => {
    setRuntimeCapabilities({ isWebMode: true })
    const saveMcpServer = vi.fn(async () => ({ ok: true as const }))
    const updateMcpServer = vi.fn(async () => ({ ok: true as const }))
    const signOutMcpServer = vi.fn(async () => ({ ok: true as const }))
    const getMcpStdioConfirmInfo = vi.fn(async () => ({
      name: 'off_stdio',
      command: 'node -e [REDACTED]',
      cwd: '/srv/mcp',
    }))
    ;(window as unknown as { openpi: Record<string, unknown> }).openpi = {
      getMcpStdioConfirmInfo,
      saveMcpServer,
      updateMcpServer,
      signOutMcpServer,
      reloadMcp: vi.fn(async () => ({ ok: true as const })),
    }

    const status: McpBuiltinStatus = {
      builtins: [],
      servers: [
        {
          name: 'off_stdio',
          scope: 'global',
          transport: 'stdio',
          exposure: 'codemode',
          enabled: false,
          blockedByTrust: false,
          command: 'node',
        },
        {
          name: 'docs',
          scope: 'global',
          transport: 'http',
          exposure: 'codemode',
          enabled: true,
          blockedByTrust: false,
          origin: 'https://docs.example.test',
          oauthStatus: 'signed_in',
        },
      ],
      errors: [],
    }

    const onError = vi.fn()
    const { getByText, getByPlaceholderText, getByRole } = render(() => (
      <McpStatusSection status={status} onError={onError} />
    ))

    // Add stdio server shows confirm dialog first and scrubs secrets in args.
    await fireEvent.click(getByText('Add server'))
    await fireEvent.input(getByPlaceholderText('e.g. github'), { target: { value: 'fs_srv' } })
    await fireEvent.input(getByPlaceholderText('e.g. npx'), { target: { value: 'npx' } })
    await fireEvent.input(getByPlaceholderText(/-y/), {
      target: { value: '--token=supersecret\nsrv' },
    })
    await fireEvent.click(getByText('Save server'))

    expect(saveMcpServer).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByRole('dialog').textContent).not.toContain('supersecret')
    expect(screen.getByRole('dialog').textContent).toContain('[REDACTED]')

    await fireEvent.click(getByText('Allow & continue'))
    await vi.waitFor(() => expect(saveMcpServer).toHaveBeenCalledTimes(1))

    // Enabling disabled stdio server in Web mode fetches full scrubbed info and requires confirmation.
    await fireEvent.click(getByRole('switch', { name: 'Enable off_stdio' }))
    await vi.waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    expect(getMcpStdioConfirmInfo).toHaveBeenCalledWith({ name: 'off_stdio' })
    expect(screen.getByRole('dialog').textContent).toContain('node -e [REDACTED]')
    expect(screen.getByRole('dialog').textContent).toContain('/srv/mcp')
    expect(updateMcpServer).not.toHaveBeenCalled()
    await fireEvent.click(getByText('Allow & continue'))
    await vi.waitFor(() =>
      expect(updateMcpServer).toHaveBeenCalledWith({ name: 'off_stdio', enabled: true })
    )

    // Fails closed if getMcpStdioConfirmInfo returns null, rejects, or is undefined.
    getMcpStdioConfirmInfo.mockResolvedValueOnce(null as never)
    await fireEvent.click(getByRole('switch', { name: 'Enable off_stdio' }))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(updateMcpServer).toHaveBeenCalledTimes(1)

    getMcpStdioConfirmInfo.mockRejectedValueOnce(new Error('rpc boom'))
    await fireEvent.click(getByRole('switch', { name: 'Enable off_stdio' }))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('rpc boom'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(updateMcpServer).toHaveBeenCalledTimes(1)

    delete (window as unknown as { openpi: Record<string, unknown> }).openpi.getMcpStdioConfirmInfo
    await fireEvent.click(getByRole('switch', { name: 'Enable off_stdio' }))
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(3))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(updateMcpServer).toHaveBeenCalledTimes(1)

    // Web mode now enables Reconnect/Sign in alongside Sign out.
    const reconnectBtn = getByRole('button', { name: 'Reconnect' }) as HTMLButtonElement
    expect(reconnectBtn.disabled).toBe(false)
    const signOutBtn = getByRole('button', { name: 'Sign out' }) as HTMLButtonElement
    expect(signOutBtn.disabled).toBe(false)
    await fireEvent.click(signOutBtn)
    await vi.waitFor(() => expect(signOutMcpServer).toHaveBeenCalledWith({ name: 'docs' }))
  })
})
