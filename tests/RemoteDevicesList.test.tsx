// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RemoteDevicesList } from '../src/components/customizations/RemoteDevicesList'
import type { RemoteDevice } from '../src/lib/ipc'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('RemoteDevicesList role reset and live expiry updates', () => {
  it('immediately resets select value to saved role on change so failed updates never show stale role', () => {
    const onSetRole = vi.fn()
    const devices: RemoteDevice[] = [
      {
        id: 2,
        name: 'iPhone',
        role: 'operator',
        createdAt: '2026-12-01T00:00:00.000Z',
        lastSeenAt: null,
        revokedAt: null,
        expiresAt: null,
      },
    ]

    render(() => (
      <RemoteDevicesList
        devices={devices}
        currentDeviceId={1}
        protectedDeviceId={null}
        isWebMode={true}
        canRevoke={true}
        canManageRoles={true}
        busy={false}
        isLastRow={true}
        onRevoke={vi.fn()}
        onSetRole={onSetRole}
      />
    ))

    const select = screen.getByLabelText('Role for iPhone') as HTMLSelectElement
    expect(select.value).toBe('operator')
    fireEvent.change(select, { target: { value: 'viewer' } })
    expect(onSetRole).toHaveBeenCalledWith(2, 'viewer')
    // DOM select stays at the persisted server role until props.devices updates.
    expect(select.value).toBe('operator')
  })

  it('automatically flips an expiring viewer device from Active to Expired at its deadline', async () => {
    vi.useFakeTimers()
    const baseNow = Date.UTC(2026, 11, 25, 12, 0, 0)
    vi.setSystemTime(baseNow)

    const devices: RemoteDevice[] = [
      {
        id: 3,
        name: 'Guest Link',
        role: 'viewer',
        createdAt: new Date(baseNow - 60_000).toISOString(),
        lastSeenAt: null,
        revokedAt: null,
        expiresAt: new Date(baseNow + 2000).toISOString(),
      },
    ]

    render(() => (
      <RemoteDevicesList
        devices={devices}
        currentDeviceId={1}
        protectedDeviceId={null}
        isWebMode={true}
        canRevoke={true}
        canManageRoles={true}
        busy={false}
        isLastRow={true}
        onRevoke={vi.fn()}
      />
    ))

    expect(screen.getByText('Active')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Revoke' })).toBeTruthy()

    await vi.advanceTimersByTimeAsync(2500)

    await waitFor(() => expect(screen.getByText('Expired')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull()
  })
})
