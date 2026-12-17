import { fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { McpStatusSection } from '../src/components/customizations/McpStatusSection'
import type { McpBuiltinStatus } from '../src/lib/ipc'

const baseStatus: McpBuiltinStatus = {
  builtins: [
    { id: 'mcp', enabled: true, activeByDefault: true, note: '1 active MCP server.' },
    { id: 'codemode', enabled: true, activeByDefault: true, note: 'Active.' },
    { id: 'tool-search', enabled: true, activeByDefault: true, note: 'Active.' },
  ],
  servers: [
    {
      name: 'docs',
      scope: 'global',
      transport: 'http',
      exposure: 'codemode',
      enabled: true,
      blockedByTrust: false,
      origin: 'https://docs.example.test',
    },
    {
      name: 'proj_srv',
      scope: 'project',
      transport: 'stdio',
      exposure: 'deferred',
      enabled: true,
      blockedByTrust: true,
      command: 'node',
    },
  ],
  errors: [],
}

describe('McpStatusSection', () => {
  const originalOpenpi = (window as unknown as { openpi?: unknown }).openpi

  afterEach(() => {
    ;(window as unknown as { openpi?: unknown }).openpi = originalOpenpi
  })

  it('toggles, updates exposure, removes global servers, and exposes Trust workspace for untrusted project servers', async () => {
    const updateMcpServer = vi.fn(async () => ({ ok: true as const }))
    const removeMcpServer = vi.fn(async () => ({ ok: true as const }))
    const reloadMcp = vi.fn(async () => ({ ok: true as const }))
    const saveMcpServer = vi.fn(async () => ({ ok: true as const }))
    ;(window as unknown as { openpi: Record<string, unknown> }).openpi = {
      updateMcpServer,
      removeMcpServer,
      reloadMcp,
      saveMcpServer,
    }

    const onChanged = vi.fn()
    const onTrustWorkspace = vi.fn()
    const { getByText, getByRole } = render(() => (
      <McpStatusSection
        status={baseStatus}
        onChanged={onChanged}
        onTrustWorkspace={onTrustWorkspace}
      />
    ))

    expect(getByText(/https:\/\/docs\.example\.test/)).toBeTruthy()
    expect(getByText('deferred')).toBeTruthy()

    await fireEvent.click(getByRole('switch', { name: 'Disable docs' }))
    await vi.waitFor(() =>
      expect(updateMcpServer).toHaveBeenCalledWith({ name: 'docs', enabled: false })
    )
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))

    const exposureTrigger = getByRole('button', { name: /Exposure for docs/ })
    await fireEvent.keyDown(exposureTrigger, { key: 'ArrowDown' })
    await vi.waitFor(() => expect(screen.getByRole('option', { name: 'Direct' })).toBeTruthy())
    await fireEvent.click(screen.getByRole('option', { name: 'Direct' }))
    await vi.waitFor(() =>
      expect(updateMcpServer).toHaveBeenCalledWith({ name: 'docs', exposure: 'direct' })
    )
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2))

    await fireEvent.click(getByRole('button', { name: 'Remove docs' }))
    await vi.waitFor(() => expect(getByText('Confirm')).toBeTruthy())
    await fireEvent.click(getByText('Confirm'))
    await vi.waitFor(() => expect(removeMcpServer).toHaveBeenCalledWith({ name: 'docs' }))

    await fireEvent.click(getByText('Trust workspace'))
    expect(onTrustWorkspace).toHaveBeenCalledTimes(1)
  })

  it('opens Add server form and keeps form open when stdio save is cancelled', async () => {
    const saveMcpServer = vi.fn(async () => ({ ok: false as const, cancelled: true }))
    ;(window as unknown as { openpi: Record<string, unknown> }).openpi = {
      saveMcpServer,
      reloadMcp: vi.fn(async () => ({ ok: true as const })),
    }

    const { getByText, getByPlaceholderText, queryByRole } = render(() => (
      <McpStatusSection status={baseStatus} />
    ))

    await fireEvent.click(getByText('Add server'))
    await fireEvent.input(getByPlaceholderText('e.g. github'), { target: { value: 'my_srv' } })
    await fireEvent.input(getByPlaceholderText('e.g. npx'), { target: { value: 'npx' } })
    await fireEvent.click(getByText('Save server'))

    await vi.waitFor(() =>
      expect(saveMcpServer).toHaveBeenCalledWith(
        expect.objectContaining({ transport: 'stdio', name: 'my_srv', command: 'npx' })
      )
    )
    expect(queryByRole('alert')).toBeNull()
    await vi.waitFor(() => expect(getByText('Save server')).toBeTruthy())
  })

  it('renders OAuth Sign in, Sign out, and Cancel sign-in controls for OAuth-eligible HTTP servers', async () => {
    const signInMcpServer = vi.fn(async () => ({ ok: true as const }))
    const signOutMcpServer = vi.fn(async () => ({ ok: true as const }))
    const cancelMcpSignIn = vi.fn(async () => ({ ok: true as const }))
    ;(window as unknown as { openpi: Record<string, unknown> }).openpi = {
      signInMcpServer,
      signOutMcpServer,
      cancelMcpSignIn,
    }
    const statusWithAuth: McpBuiltinStatus = {
      ...baseStatus,
      servers: [
        { ...baseStatus.servers[0], oauthStatus: 'sign_in_required' },
        {
          name: 'authed',
          scope: 'global',
          transport: 'http',
          exposure: 'codemode',
          enabled: true,
          blockedByTrust: false,
          origin: 'https://authed.example.test',
          oauthStatus: 'signed_in',
        },
      ],
    }

    const { getByText, getAllByText } = render(() => <McpStatusSection status={statusWithAuth} />)
    expect(getByText('Sign in required')).toBeTruthy()
    expect(getByText('Signed in')).toBeTruthy()

    await fireEvent.click(getByText('Sign in'))
    await vi.waitFor(() => expect(signInMcpServer).toHaveBeenCalledWith({ name: 'docs' }))

    const signOutButtons = getAllByText('Sign out')
    expect(signOutButtons).toHaveLength(2)
    await fireEvent.click(signOutButtons[0])
    await vi.waitFor(() => expect(signOutMcpServer).toHaveBeenCalledWith({ name: 'docs' }))
    await fireEvent.click(signOutButtons[1])
    await vi.waitFor(() => expect(signOutMcpServer).toHaveBeenCalledWith({ name: 'authed' }))
  })
})
