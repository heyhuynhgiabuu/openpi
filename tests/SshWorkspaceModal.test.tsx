// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library'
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
  detectedPlatform: { platform: 'linux', arch: 'x64', home: '/home/ubuntu', warnings: [] },
  createdAt: '2026-10-27T00:00:00.000Z',
  lastConnectedAt: null,
}

const secondTarget: RemoteTargetSummary = {
  ...baseTarget,
  id: 't2',
  label: 'Pi-hole',
  host: 'pi.local',
  detectedPlatform: { platform: 'linux', arch: 'arm64', home: '/home/pi', warnings: [] },
}

interface MockApi {
  listRemoteTargets: ReturnType<typeof vi.fn>
  saveRemoteTarget: ReturnType<typeof vi.fn>
  deleteRemoteTarget: ReturnType<typeof vi.fn>
  scanSshHostKey: ReturnType<typeof vi.fn>
  acceptSshHostKey: ReturnType<typeof vi.fn>
  forgetSshHostKey: ReturnType<typeof vi.fn>
  testSshTarget: ReturnType<typeof vi.fn>
  addRemoteWorkspace: ReturnType<typeof vi.fn>
}

describe('SshWorkspaceModal', () => {
  let state: RemoteTargetSummary[]
  let api: MockApi

  const installApi = () => {
    Object.defineProperty(window, 'openpi', { configurable: true, writable: true, value: api })
  }

  beforeEach(() => {
    state = [{ ...baseTarget }]
    api = {
      listRemoteTargets: vi.fn(async () => state.map((t) => ({ ...t }))),
      saveRemoteTarget: vi.fn(async (input: { label: string; host: string }) => {
        const created: RemoteTargetSummary = { ...baseTarget, id: 't3', ...input }
        state = [...state, created]
        return created
      }),
      deleteRemoteTarget: vi.fn(async (id: string) => {
        state = state.filter((t) => t.id !== id)
        return true
      }),
      scanSshHostKey: vi.fn(async () => ({
        targetId: 't1',
        host: 'dev.example.com',
        hostKeyAlias: 'openpi-ssh-t1',
        lines: ['openpi-ssh-t1 ssh-ed25519 AAAA'],
        fingerprints: ['256 SHA256:TESTFINGERPRINT dev.example.com (ED25519)'],
        alreadyTrusted: false,
      })),
      acceptSshHostKey: vi.fn(async () => {
        state = state.map((t) => (t.id === 't1' ? { ...t, hostKeyTrusted: true } : t))
        return state[0]
      }),
      forgetSshHostKey: vi.fn(async () => {
        state = state.map((t) => (t.id === 't1' ? { ...t, hostKeyTrusted: false } : t))
        return state[0]
      }),
      testSshTarget: vi.fn(async () => ({
        ok: true,
        hostKeyStatus: 'trusted' as const,
        platform: { platform: 'linux', arch: 'x64', home: '/home/ubuntu', warnings: [] },
      })),
      addRemoteWorkspace: vi.fn(async () => ({
        workspaceKey: 'ssh://t1/%2Fhome%2Fubuntu',
        displayName: 'Devbox:ubuntu',
      })),
    }
    installApi()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  const renderModal = () => {
    const onClose = vi.fn()
    const onOpenRemoteWorkspace = vi.fn()
    render(() => (
      <SshWorkspaceModal onClose={onClose} onOpenRemoteWorkspace={onOpenRemoteWorkspace} />
    ))
    return { onClose, onOpenRemoteWorkspace }
  }

  it('walks through Scan -> Trust -> Test -> Open workspace and remounts form on Add', async () => {
    const { onClose, onOpenRemoteWorkspace } = renderModal()
    await waitFor(() => expect(screen.getByText('Host key not verified')).toBeTruthy())

    fireEvent.click(screen.getByText('Edit'))
    await waitFor(() =>
      expect(screen.getByPlaceholderText<HTMLInputElement>('dev.example.com').value).toBe(
        'dev.example.com'
      )
    )
    fireEvent.click(screen.getByText('Add SSH target'))
    await waitFor(() =>
      expect(screen.getByPlaceholderText<HTMLInputElement>('dev.example.com').value).toBe('')
    )
    fireEvent.click(screen.getByText('Cancel'))

    fireEvent.click(await screen.findByText('Scan host key'))
    await waitFor(() => expect(screen.getByText(/SHA256:TESTFINGERPRINT/)).toBeTruthy())
    fireEvent.click(screen.getByText('Trust this key'))
    await waitFor(() => {
      expect(screen.getByText('Host key trusted')).toBeTruthy()
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Test connection' }).disabled
      ).toBe(false)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))
    await waitFor(() => {
      expect(screen.getByText(/Connected \(linux\/x64/)).toBeTruthy()
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Open workspace' }).disabled
      ).toBe(false)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Open workspace' }))
    await waitFor(() =>
      expect(onOpenRemoteWorkspace).toHaveBeenCalledWith('ssh://t1/%2Fhome%2Fubuntu')
    )
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('renders the add form directly with no Cancel when there are zero targets', async () => {
    state = []
    renderModal()
    await waitFor(() =>
      expect(screen.getByText('No SSH targets yet. Add a host to get started.')).toBeTruthy()
    )
    expect(screen.queryByText(/optional/i)).toBeNull()
    expect(screen.getByText('*')).toBeTruthy()
    expect(screen.queryByText('Cancel')).toBeNull()
    expect(screen.getByText('Add target')).toBeTruthy()
  })

  it('closes on Escape and on backdrop click, but not on sheet click', async () => {
    const { onClose } = renderModal()
    await waitFor(() => expect(screen.getByText('Host key not verified')).toBeTruthy())

    const backdrop = document.querySelector('.modal-backdrop')
    expect(backdrop).toBeTruthy()
    if (backdrop) fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)

    const sheet = document.querySelector('.ssh-sheet')
    expect(sheet).toBeTruthy()
    if (sheet) fireEvent.click(sheet)
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('requires delete confirmation and resets remoteCwd to the surviving target home', async () => {
    state = [{ ...baseTarget }, { ...secondTarget }]
    renderModal()
    await waitFor(() => expect(screen.getByText('Host key not verified')).toBeTruthy())

    const pathInput = () => screen.getByPlaceholderText<HTMLInputElement>('/home/ubuntu/project')
    await waitFor(() => expect(pathInput().value).toBe('/home/ubuntu'))

    const deleteBtn = screen.getByLabelText<HTMLButtonElement>('Delete target')
    fireEvent.click(deleteBtn)
    expect(api.deleteRemoteTarget).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByText('Confirm delete?')).toBeTruthy())

    fireEvent.click(screen.getByText('Confirm delete?'))
    await waitFor(() => expect(api.deleteRemoteTarget).toHaveBeenCalledWith('t1'))
    await waitFor(() => expect(pathInput().value).toBe('/home/pi'))
    expect(screen.queryByText('Devbox', { selector: '.ssh-detail-title' })).toBeNull()
  })
})
