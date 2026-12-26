// @vitest-environment jsdom
import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkGondolin } from '../daemon/cli/doctorChecks'
import { GondolinSecretsCard } from '../src/components/customizations/GondolinSecretsCard'
import { TopBarMoreMenu } from '../src/components/TopBarMoreMenu'
import type { GondolinSecretMeta } from '../src/lib/ipc/gondolin'

describe('Gondolin doctor check and GondolinSecretsCard UI', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('checkGondolin reports unsupported on Windows without downloading anything', () => {
    const res = checkGondolin({
      repoRoot: process.cwd(),
      platform: 'win32',
      arch: 'x64',
      homeDir: '/tmp',
      env: {},
    })
    expect(res.name).toBe('gondolin')
    expect(res.status).toBe('warn')
    expect(res.detail).toContain('unsupported')
  })

  it('renders Gondolin status and adds/deletes placeholder secrets without echoing secret values', async () => {
    let stored: GondolinSecretMeta[] = []
    const getStatus = vi.fn(async () => ({
      supported: true,
      vmm: 'krun' as const,
      assetsReady: true,
      platform: 'darwin',
      arch: 'arm64',
    }))
    const listSecrets = vi.fn(async () => [...stored])
    const setSecret = vi.fn(
      async (input: { name: string; hosts: readonly string[]; value: string }) => {
        const meta: GondolinSecretMeta = {
          name: input.name,
          hosts: [...input.hosts],
          updatedAt: Date.now(),
        }
        stored = [...stored, meta]
        return meta
      }
    )
    const deleteSecret = vi.fn(async (name: string) => {
      stored = stored.filter((s) => s.name !== name)
      return { deleted: true }
    })

    // SAFETY: test stub providing only the gondolin namespace read by GondolinSecretsCard.
    ;(window as unknown as { openpi?: unknown }).openpi = {
      gondolin: { getStatus, listSecrets, setSecret, deleteSecret },
    }

    const onError = vi.fn()
    const { getByLabelText, getByText, container } = render(() => (
      <GondolinSecretsCard disabled={false} onError={onError} />
    ))

    await waitFor(() => expect(getByText('libkrun ready')).toBeTruthy())

    fireEvent.input(getByLabelText('Secret env name'), { target: { value: 'GH_TOKEN' } })
    fireEvent.input(getByLabelText('Allowed hosts'), { target: { value: 'api.github.com' } })
    fireEvent.input(getByLabelText('Secret value'), { target: { value: 'ghp_hidden_secret_123' } })
    flush()
    fireEvent.submit(container.querySelector('form') as HTMLFormElement)

    await waitFor(() => expect(setSecret).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(getByText('GH_TOKEN')).toBeTruthy())
    expect(container.textContent).not.toContain('ghp_hidden_secret_123')

    fireEvent.click(getByLabelText('Delete secret GH_TOKEN'))
    await waitFor(() => expect(deleteSecret).toHaveBeenCalledWith('GH_TOKEN'))
    expect(onError).not.toHaveBeenCalled()
  })

  it('TopBarMoreMenu routes New in Micro-VM through onNewGondolinSession and hides when omitted', () => {
    const onNewGondolinSession = vi.fn()
    const { getByLabelText, getByText } = render(() => (
      <TopBarMoreMenu
        sessionName="Test"
        sessionPath="durable://1"
        workspacePath="/tmp/worktrees/wt-1"
        isPinned={false}
        onRename={vi.fn()}
        onNewSession={vi.fn()}
        onNewWorktreeSession={vi.fn()}
        onNewGondolinSession={onNewGondolinSession}
      />
    ))
    fireEvent.click(getByLabelText('More session actions'))
    flush()
    fireEvent.click(getByText('New in Micro-VM (Worktree)'))
    expect(onNewGondolinSession).toHaveBeenCalledTimes(1)

    const { getByLabelText: getBtn2, queryByText } = render(() => (
      <TopBarMoreMenu
        sessionName="Remote"
        sessionPath="durable://2"
        workspacePath="ssh://host/repo"
        isPinned={false}
        onRename={vi.fn()}
        onNewSession={vi.fn()}
      />
    ))
    fireEvent.click(getBtn2('More session actions'))
    flush()
    expect(queryByText(/New in Micro-VM/)).toBeNull()
  })
})
