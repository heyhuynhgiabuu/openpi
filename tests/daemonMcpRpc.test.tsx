import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { buildMcpRpcMethods } from '../daemon/rpc/mcpMethods'
import { openPermissionStore } from '../electron/services/permissionStore'
import type { DurableMainHost } from '../electron/session/durableMainTypes'
import { createNotificationStore } from '../electron/session/notificationStore'
import { SessionIndexStore } from '../electron/session/sessionIndex'
import { McpStatusSection } from '../src/components/customizations/McpStatusSection'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import type { McpBuiltinStatus } from '../src/lib/ipc'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

const originalOpenpi = (window as unknown as { openpi?: unknown }).openpi

afterEach(() => {
  resetRuntimeCapabilities()
  ;(window as unknown as { openpi?: unknown }).openpi = originalOpenpi
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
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
        getMcpOAuth: async () => ({ cancelSignIn, signOut }),
      } as unknown as DurableMainHost,
      onNotificationsChanged: async () => undefined,
      onPermissionsChanged: () => undefined,
      onAudit: (line) => audits.push(line),
    })
    const rpc = createRpcDispatcher({
      methods: new Map(methods),
      isControlEnabled: () => controlEnabled,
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
            { name: 'local', transport: 'stdio', command: 'npx', args: ['-y', 'srv'] },
            { deviceId: 7 }
          )
        ).status
      ).toBe(200)
      expect(
        audits.some(
          (a) => a.includes('server="local"') && a.includes('transport=stdio') && a.includes('#7')
        )
      ).toBe(true)

      expect(
        (await rpc.dispatch('mcp.updateServer', { name: 'local', enabled: false }, { deviceId: 7 }))
          .status
      ).toBe(200)
      expect(cancelSignIn).toHaveBeenCalledWith('local')

      expect((await rpc.dispatch('mcp.signOut', { name: 'local' }, { deviceId: 7 })).status).toBe(
        200
      )
      expect(signOut).toHaveBeenCalled()

      expect(
        (await rpc.dispatch('mcp.removeServer', { name: 'local' }, { deviceId: 7 })).status
      ).toBe(200)
      expect(cancelSignIn).toHaveBeenCalledTimes(2)
      expect(reloadMcp).toHaveBeenCalledTimes(3)
    } finally {
      await db.close()
    }
  })

  it('requires confirmation modal in Web mode for adding/enabling stdio servers and disables Sign in while keeping Sign out enabled', async () => {
    setRuntimeCapabilities({ isWebMode: true })
    const saveMcpServer = vi.fn(async () => ({ ok: true as const }))
    const updateMcpServer = vi.fn(async () => ({ ok: true as const }))
    const signOutMcpServer = vi.fn(async () => ({ ok: true as const }))
    ;(window as unknown as { openpi: Record<string, unknown> }).openpi = {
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

    const { getByText, getByPlaceholderText, getByRole } = render(() => (
      <McpStatusSection status={status} />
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

    // Enabling disabled stdio server in Web mode also requires confirmation.
    await fireEvent.click(getByRole('switch', { name: 'Enable off_stdio' }))
    expect(updateMcpServer).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeTruthy()
    await fireEvent.click(getByText('Allow & continue'))
    await vi.waitFor(() =>
      expect(updateMcpServer).toHaveBeenCalledWith({ name: 'off_stdio', enabled: true })
    )

    // Web mode disables Reconnect/Sign in but keeps Sign out enabled.
    const reconnectBtn = getByRole('button', { name: 'Reconnect' }) as HTMLButtonElement
    expect(reconnectBtn.disabled).toBe(true)
    const signOutBtn = getByRole('button', { name: 'Sign out' }) as HTMLButtonElement
    expect(signOutBtn.disabled).toBe(false)
    await fireEvent.click(signOutBtn)
    await vi.waitFor(() => expect(signOutMcpServer).toHaveBeenCalledWith({ name: 'docs' }))
  })
})
