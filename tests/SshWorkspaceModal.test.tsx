import { fireEvent, render, screen, waitFor } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SshWorkspaceModal } from '../src/components/remote/SshWorkspaceModal'
import type { RemoteTargetSummary } from '../src/lib/ipc'

const baseTarget: RemoteTargetSummary = {
  id: 't1',
  label: 'Devbox',
  host: 'dev.example.com',
  user: 'ubuntu',
  port: 22,
  identityFile: null,
  configFile: null,
  loginShell: true,
  hostKeyAlias: 'openpi-ssh-t1',
  hostKeyTrusted: false,
  detectedPlatform: null,
  createdAt: '2026-10-27T00:00:00.000Z',
  lastConnectedAt: null,
}

describe('SshWorkspaceModal TOFU flow', () => {
  let state: RemoteTargetSummary[]

  beforeEach(() => {
    state = [{ ...baseTarget }]
    const api = {
      listRemoteTargets: vi.fn(async () => state.map((t) => ({ ...t }))),
      saveRemoteTarget: vi.fn(async (input: { label: string; host: string }) => {
        const created: RemoteTargetSummary = { ...baseTarget, id: 't2', ...input }
        state = [...state, created]
        return created
      }),
      deleteRemoteTarget: vi.fn(async () => true),
      scanSshHostKey: vi.fn(async () => ({
        targetId: 't1',
        host: 'dev.example.com',
        hostKeyAlias: 'openpi-ssh-t1',
        lines: ['openpi-ssh-t1 ssh-ed25519 AAAA'],
        fingerprints: ['256 SHA256:TESTFINGERPRINT dev.example.com (ED25519)'],
        alreadyTrusted: false,
      })),
      acceptSshHostKey: vi.fn(async () => {
        state[0] = { ...state[0], hostKeyTrusted: true }
        return state[0]
      }),
      forgetSshHostKey: vi.fn(async () => {
        state[0] = { ...state[0], hostKeyTrusted: false }
        return state[0]
      }),
      testSshTarget: vi.fn(async () => {
        state[0] = {
          ...state[0],
          detectedPlatform: { platform: 'linux', arch: 'x64', home: '/home/ubuntu', warnings: [] },
        }
        return {
          ok: true,
          hostKeyStatus: 'trusted' as const,
          platform: state[0].detectedPlatform,
        }
      }),
      addRemoteWorkspace: vi.fn(async () => ({
        workspaceKey: 'ssh://t1/%2Fhome%2Fubuntu',
        displayName: 'Devbox:ubuntu',
      })),
    }
    ;(window as unknown as { openpi: unknown }).openpi = api
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('walks through Scan -> Trust -> Test -> Open Remote Workspace and remounts form on Add', async () => {
    const onClose = vi.fn()
    const onOpenRemoteWorkspace = vi.fn()
    render(() => (
      <SshWorkspaceModal onClose={onClose} onOpenRemoteWorkspace={onOpenRemoteWorkspace} />
    ))

    await waitFor(() => expect(screen.getByText('Host key not verified')).toBeTruthy())

    // Remount check: Edit existing target -> click Add SSH target -> host input must be blank!
    fireEvent.click(screen.getByText('Edit'))
    await waitFor(() =>
      expect((screen.getByPlaceholderText('dev.example.com') as HTMLInputElement).value).toBe(
        'dev.example.com'
      )
    )
    fireEvent.click(screen.getByText('Add SSH target'))
    await waitFor(() =>
      expect((screen.getByPlaceholderText('dev.example.com') as HTMLInputElement).value).toBe('')
    )
    fireEvent.click(screen.getByText('Cancel'))

    // TOFU flow: Scan -> Trust -> Test -> Open
    await waitFor(() => expect(screen.getByText('Scan Host Key')).toBeTruthy())
    fireEvent.click(screen.getByText('Scan Host Key'))
    await waitFor(() => expect(screen.getByText(/SHA256:TESTFINGERPRINT/)).toBeTruthy())
    fireEvent.click(screen.getByText('Trust Host Key'))
    await waitFor(() => {
      expect(screen.getByText('Host key trusted')).toBeTruthy()
      expect((screen.getByText('Test Connection') as HTMLButtonElement).disabled).toBe(false)
    })

    fireEvent.click(screen.getByText('Test Connection'))
    await waitFor(() => {
      expect(screen.getByText(/Connected \(linux\/x64/)).toBeTruthy()
      expect((screen.getByText('Open Remote Workspace') as HTMLButtonElement).disabled).toBe(false)
    })

    fireEvent.click(screen.getByText('Open Remote Workspace'))
    await waitFor(() =>
      expect(onOpenRemoteWorkspace).toHaveBeenCalledWith('ssh://t1/%2Fhome%2Fubuntu')
    )
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
