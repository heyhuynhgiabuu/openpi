// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RemoteSection } from '../src/components/customizations/RemoteSection'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import type { RemoteStatus } from '../src/lib/ipc'

describe('RemoteSection', () => {
  const remoteStatus = vi.fn<() => Promise<RemoteStatus>>()
  const remoteSetEnabled = vi.fn<(enabled: boolean) => Promise<void>>()
  const remoteSetControlEnabled = vi.fn<(enabled: boolean) => Promise<void>>()
  const remoteBeginPairing = vi.fn<() => Promise<{ code: string; expiresAt: number }>>()
  const remoteCancelPairing = vi.fn<() => Promise<void>>()
  const remoteRevokeDevice = vi.fn<(id: number) => Promise<void>>()
  const writeText = vi.fn<(text: string) => Promise<void>>()
  const onError = vi.fn<(message: string) => void>()

  beforeEach(() => {
    vi.clearAllMocks()
    remoteStatus.mockReset()
    remoteStatus.mockResolvedValue({
      enabled: false,
      port: 8787,
      controlEnabled: false,
      devices: [],
    })
    remoteSetEnabled.mockResolvedValue(undefined)
    remoteSetControlEnabled.mockResolvedValue(undefined)
    remoteBeginPairing.mockResolvedValue({
      code: '482913',
      expiresAt: Date.now() + 5 * 60_000,
    })
    remoteCancelPairing.mockResolvedValue(undefined)
    remoteRevokeDevice.mockResolvedValue(undefined)
    writeText.mockResolvedValue(undefined)

    Object.assign(window, {
      openpi: {
        remoteStatus,
        remoteSetEnabled,
        remoteSetControlEnabled,
        remoteBeginPairing,
        remoteCancelPairing,
        remoteRevokeDevice,
      },
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
  })

  afterEach(() => {
    cleanup()
    resetRuntimeCapabilities()
    vi.useRealTimers()
  })

  it('renders disabled monitoring switch and enables monitoring and control', async () => {
    render(() => <RemoteSection onError={onError} />)
    await waitFor(() => expect(remoteStatus).toHaveBeenCalledTimes(1))

    const monitoring = screen.getByRole('switch', { name: 'Remote monitoring' })
    expect(monitoring.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText('Off')).toBeTruthy()
    expect(screen.queryByRole('switch', { name: 'Remote control' })).toBeNull()
    await waitFor(() => expect((monitoring as HTMLButtonElement).disabled).toBe(false))

    remoteStatus.mockResolvedValueOnce({
      enabled: true,
      port: 8787,
      controlEnabled: false,
      devices: [],
    })
    fireEvent.click(monitoring)
    await waitFor(() => expect(remoteSetEnabled).toHaveBeenCalledWith(true))
    await screen.findByText('Serving :8787')

    const control = screen.getByRole('switch', { name: 'Remote control' })
    expect(control.getAttribute('aria-checked')).toBe('false')
    await waitFor(() => expect((control as HTMLButtonElement).disabled).toBe(false))
    remoteStatus.mockResolvedValueOnce({
      enabled: true,
      port: 8787,
      controlEnabled: true,
      devices: [],
    })
    fireEvent.click(control)
    await waitFor(() => expect(remoteSetControlEnabled).toHaveBeenCalledWith(true))
    await waitFor(() => expect(control.getAttribute('aria-checked')).toBe('true'))
  })

  it('handles pairing code show, copy, clipboard rejection, cancel, and unmount cleanup', async () => {
    remoteStatus.mockResolvedValue({
      enabled: true,
      port: 8787,
      controlEnabled: false,
      devices: [],
    })
    const { unmount } = render(() => <RemoteSection onError={onError} />)
    await screen.findByText('Serving :8787')

    fireEvent.click(screen.getByRole('button', { name: 'Show code' }))
    await screen.findByText('482913')
    expect(remoteBeginPairing).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('482913'))
    await screen.findByRole('button', { name: 'Copied' })

    writeText.mockRejectedValueOnce(new Error('Clipboard denied'))
    fireEvent.click(screen.getByRole('button', { name: 'Copied' }))
    await waitFor(() => expect(onError).toHaveBeenCalledWith('Clipboard denied'))

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(remoteCancelPairing).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByText('482913')).toBeNull())
    const showAgain = screen.getByRole('button', { name: 'Show code' }) as HTMLButtonElement
    await waitFor(() => expect(showAgain.disabled).toBe(false))

    fireEvent.click(showAgain)
    await screen.findByText('482913')
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await screen.findByRole('button', { name: 'Copied' })
    unmount()
  })

  it('renders each active and revoked device once and revokes active devices', async () => {
    remoteStatus.mockResolvedValue({
      enabled: true,
      port: 8787,
      controlEnabled: false,
      devices: [
        {
          id: 1,
          name: 'iPhone 16',
          createdAt: new Date(Date.UTC(2026, 11, 1, 12, 0)).toISOString(),
          lastSeenAt: new Date(Date.UTC(2026, 11, 2, 12, 0)).toISOString(),
          revokedAt: null,
        },
        {
          id: 2,
          name: 'Old iPad',
          createdAt: new Date(Date.UTC(2026, 10, 1, 12, 0)).toISOString(),
          lastSeenAt: null,
          revokedAt: new Date(Date.UTC(2026, 10, 15, 12, 0)).toISOString(),
        },
      ],
    })
    render(() => <RemoteSection onError={onError} />)
    await screen.findByText('Devices')

    expect(screen.getAllByText('iPhone 16')).toHaveLength(1)
    expect(screen.getAllByText('Old iPad')).toHaveLength(1)
    expect(screen.getByText('Active')).toBeTruthy()
    expect(screen.getByText('Revoked')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Revoke' })).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }))
    await waitFor(() => expect(remoteRevokeDevice).toHaveBeenCalledWith(1))
  })

  it('in Web mode hides host controls, badges current/local devices, and disables revoke when read-only', async () => {
    setRuntimeCapabilities({
      isWebMode: true,
      canManageRemoteHost: false,
      canManageDevices: true,
      controlEnabled: false,
    })
    remoteStatus.mockResolvedValue({
      enabled: true,
      port: null,
      controlEnabled: false,
      currentDeviceId: 2,
      protectedDeviceId: 1,
      devices: [
        {
          id: 1,
          name: 'local-desktop',
          createdAt: new Date(Date.UTC(2026, 11, 1)).toISOString(),
          lastSeenAt: null,
          revokedAt: null,
        },
        {
          id: 2,
          name: 'Browser',
          createdAt: new Date(Date.UTC(2026, 11, 2)).toISOString(),
          lastSeenAt: null,
          revokedAt: null,
        },
        {
          id: 3,
          name: 'Old Phone',
          createdAt: new Date(Date.UTC(2026, 11, 3)).toISOString(),
          lastSeenAt: null,
          revokedAt: null,
        },
      ],
    })
    render(() => <RemoteSection onError={onError} />)
    await screen.findByText('Local desktop')
    expect(screen.getByText('Paired Devices')).toBeTruthy()
    expect(screen.queryByRole('switch', { name: 'Remote monitoring' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Show code' })).toBeNull()
    expect(screen.getByText('This device')).toBeTruthy()
    const revokeBtns = screen.getAllByRole('button', { name: 'Revoke' })
    expect(revokeBtns).toHaveLength(1)
    expect((revokeBtns[0] as HTMLButtonElement).disabled).toBe(true)
  })

  it('supports changing device roles, keeps expiring viewer links non-editable, and mints viewer links', async () => {
    const remoteSetDeviceRole = vi.fn(async () => undefined)
    const remoteCreateViewerInvite = vi.fn(async () => ({
      inviteToken: 'tok_viewer_abc1234567890',
      inviteExpiresAt: Date.now() + 15 * 60_000,
      deviceTtlMinutes: 1440,
      name: 'Teammate',
    }))
    Object.assign(window.openpi, { remoteSetDeviceRole, remoteCreateViewerInvite })
    setRuntimeCapabilities({
      isWebMode: true,
      canManageRemoteHost: false,
      canManageDevices: true,
      controlEnabled: true,
    })
    remoteStatus.mockResolvedValue({
      enabled: true,
      port: null,
      controlEnabled: true,
      currentDeviceId: 1,
      protectedDeviceId: null,
      devices: [
        {
          id: 1,
          name: 'Mac Owner',
          role: 'owner',
          createdAt: new Date(Date.UTC(2026, 11, 1)).toISOString(),
          lastSeenAt: null,
          revokedAt: null,
          expiresAt: null,
        },
        {
          id: 2,
          name: 'iPhone',
          role: 'operator',
          createdAt: new Date(Date.UTC(2026, 11, 2)).toISOString(),
          lastSeenAt: null,
          revokedAt: null,
          expiresAt: null,
        },
        {
          id: 3,
          name: 'Guest Link',
          role: 'viewer',
          createdAt: new Date(Date.UTC(2026, 11, 3)).toISOString(),
          lastSeenAt: null,
          revokedAt: null,
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
      ],
    })

    render(() => <RemoteSection onError={onError} />)
    const roleSelect = (await screen.findByLabelText('Role for iPhone')) as HTMLSelectElement
    expect(roleSelect.value).toBe('operator')
    expect(screen.queryByLabelText('Role for Guest Link')).toBeNull()

    fireEvent.change(roleSelect, { target: { value: 'viewer' } })
    await waitFor(() => expect(remoteSetDeviceRole).toHaveBeenCalledWith(2, 'viewer'))

    const createBtn = screen.getByRole('button', { name: 'Create link' }) as HTMLButtonElement
    await waitFor(() => expect(createBtn.disabled).toBe(false))
    fireEvent.click(createBtn)
    const linkEl = await screen.findByTestId('viewer-invite-url')
    expect(linkEl.textContent).toContain('/#viewer=tok_viewer_abc1234567890')
  })
})
