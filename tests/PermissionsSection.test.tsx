// @vitest-environment jsdom
import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PermissionsSection } from '../src/components/customizations/PermissionsSection'
import type { PermissionSettingsSnapshot } from '../src/lib/permissionTypes'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('PermissionsSection', () => {
  it('loads defaults, changes mode, and opens MCP rule drawer to add a rule', async () => {
    let current: PermissionSettingsSnapshot = {
      localMode: 'scoped',
      remoteMode: 'scoped',
      rules: [],
    }
    const setDefaultPermissionMode = vi.fn(
      async (scope: 'local' | 'remote', mode: 'strict' | 'scoped' | 'yolo') => {
        current =
          scope === 'local' ? { ...current, localMode: mode } : { ...current, remoteMode: mode }
        return current
      }
    )
    const addPermissionRule = vi.fn(async (input) => {
      const created = {
        id: 'rule-1',
        ...input,
        createdAt: '2026-12-15T00:00:00Z',
      }
      current = { ...current, rules: [...current.rules, created] }
      return created
    })

    vi.stubGlobal('openpi', {
      getPermissionSettings: vi.fn(async () => current),
      setDefaultPermissionMode,
      addPermissionRule,
      deletePermissionRule: vi.fn(async () => true),
      onPermissionsChanged: vi.fn(() => () => undefined),
    })

    const { getByLabelText, getByText, findAllByText, findByPlaceholderText } = render(() => (
      <PermissionsSection
        policyPrefs={{
          preApplyReview: false,
          sandboxNetworkEgress: false,
          sandboxStrictHomeReads: false,
        }}
        savedKey={null}
        onSavePolicyPref={vi.fn()}
        onResetPolicyPref={vi.fn()}
        onError={vi.fn()}
      />
    ))

    const localSelect = getByLabelText('This computer permission mode') as HTMLSelectElement
    fireEvent.change(localSelect, { target: { value: 'yolo' } })
    await waitFor(() => {
      expect(setDefaultPermissionMode).toHaveBeenCalledWith('local', 'yolo')
    })

    fireEvent.click(getByText('Advanced'))
    const openButtons = await findAllByText('Open')
    fireEvent.click(openButtons[0]) // MCP tools

    const input = (await findByPlaceholderText(/mcp__github__/i)) as HTMLInputElement
    fireEvent.input(input, { target: { value: 'mcp__github__*' } })
    const addBtn = getByText('Add') as HTMLButtonElement
    await waitFor(() => expect(addBtn.disabled).toBe(false))
    fireEvent.click(addBtn)

    await waitFor(() => {
      expect(addPermissionRule).toHaveBeenCalledWith({
        scope: 'local',
        category: 'mcp_tool',
        action: 'allow',
        pattern: 'mcp__github__*',
      })
    })
  })

  it('displays honest macOS FS sandbox status and preserves it across mode changes', async () => {
    let current: PermissionSettingsSnapshot = {
      localMode: 'scoped',
      remoteMode: 'scoped',
      rules: [],
      sandbox: { active: true, backend: 'macos-seatbelt', scope: 'filesystem' },
    }
    vi.stubGlobal('openpi', {
      getPermissionSettings: vi.fn(async () => current),
      setDefaultPermissionMode: vi.fn(async (scope, mode) => {
        current =
          scope === 'local' ? { ...current, localMode: mode } : { ...current, remoteMode: mode }
        return current
      }),
      addPermissionRule: vi.fn(),
      deletePermissionRule: vi.fn(),
      onPermissionsChanged: vi.fn(() => () => undefined),
    })

    const { findByText, getByLabelText } = render(() => (
      <PermissionsSection
        policyPrefs={{
          preApplyReview: false,
          sandboxNetworkEgress: false,
          sandboxStrictHomeReads: false,
        }}
        savedKey={null}
        onSavePolicyPref={vi.fn()}
        onResetPolicyPref={vi.fn()}
        onError={vi.fn()}
      />
    ))

    expect(await findByText('macOS FS active')).toBeTruthy()
    fireEvent.change(getByLabelText('This computer permission mode'), {
      target: { value: 'strict' },
    })
    expect(await findByText('macOS FS active')).toBeTruthy()
  })

  it('displays FS + Net badge and Network egress drawer without Remote tab or Ask action', async () => {
    const addPermissionRule = vi.fn(async (input) => ({
      id: 'net-1',
      ...input,
      createdAt: '2026-12-18T00:00:00Z',
    }))
    const current: PermissionSettingsSnapshot = {
      localMode: 'scoped',
      remoteMode: 'scoped',
      rules: [],
      sandbox: { active: true, backend: 'macos-seatbelt', scope: 'filesystem-network' },
    }
    vi.stubGlobal('openpi', {
      getPermissionSettings: vi.fn(async () => current),
      setDefaultPermissionMode: vi.fn(async () => current),
      addPermissionRule,
      deletePermissionRule: vi.fn(async () => true),
      onPermissionsChanged: vi.fn(() => () => undefined),
    })

    const {
      findByText,
      findAllByText,
      getByText,
      queryByRole,
      getByLabelText,
      findByPlaceholderText,
    } = render(() => (
      <PermissionsSection
        policyPrefs={{
          preApplyReview: false,
          sandboxNetworkEgress: true,
          sandboxStrictHomeReads: false,
        }}
        savedKey={null}
        onSavePolicyPref={vi.fn()}
        onResetPolicyPref={vi.fn()}
        onError={vi.fn()}
      />
    ))

    expect(await findByText('macOS FS + Net active')).toBeTruthy()
    fireEvent.click(getByText('Advanced'))
    const openButtons = await findAllByText('Open')
    fireEvent.click(openButtons[2]) // Network egress (after MCP tools and Browser URLs)

    expect(await findByText('registry.npmjs.org')).toBeTruthy()
    expect(queryByRole('tab', { name: 'Remote' })).toBeNull()
    const actionSelect = getByLabelText('Custom host rules action') as HTMLSelectElement
    expect([...actionSelect.options].map((o) => o.value)).toEqual(['allow', 'deny'])

    const input = (await findByPlaceholderText(/api\.stripe\.com/i)) as HTMLInputElement
    fireEvent.input(input, { target: { value: 'api.stripe.com' } })
    const addBtn = getByText('Add') as HTMLButtonElement
    await waitFor(() => expect(addBtn.disabled).toBe(false))
    fireEvent.click(addBtn)

    await waitFor(() => {
      expect(addPermissionRule).toHaveBeenCalledWith({
        scope: 'local',
        category: 'network_host',
        action: 'allow',
        pattern: 'api.stripe.com',
      })
    })
  })

  it('displays honest Linux FS active badge when linux-bwrap backend is active', async () => {
    const current: PermissionSettingsSnapshot = {
      localMode: 'scoped',
      remoteMode: 'scoped',
      rules: [],
      sandbox: { active: true, backend: 'linux-bwrap', scope: 'filesystem' },
    }
    vi.stubGlobal('openpi', {
      getPermissionSettings: vi.fn(async () => current),
      setDefaultPermissionMode: vi.fn(async () => current),
      addPermissionRule: vi.fn(),
      deletePermissionRule: vi.fn(),
      onPermissionsChanged: vi.fn(() => () => undefined),
    })

    const { findByText } = render(() => (
      <PermissionsSection
        policyPrefs={{
          preApplyReview: false,
          sandboxNetworkEgress: false,
          sandboxStrictHomeReads: false,
        }}
        savedKey={null}
        onSavePolicyPref={vi.fn()}
        onResetPolicyPref={vi.fn()}
        onError={vi.fn()}
      />
    ))

    expect(await findByText('Linux FS active')).toBeTruthy()
  })
})
