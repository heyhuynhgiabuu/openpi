// @vitest-environment jsdom
import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PermissionsSection } from '../src/components/customizations/PermissionsSection'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'
import type { PermissionSettingsSnapshot } from '../src/lib/permissionTypes'
import { DEFAULT_POLICY_PREFERENCES } from '../src/lib/policyPreferences'

afterEach(() => {
  vi.unstubAllGlobals()
  resetRuntimeCapabilities()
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
        policyPrefs={DEFAULT_POLICY_PREFERENCES}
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
        policyPrefs={DEFAULT_POLICY_PREFERENCES}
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
        policyPrefs={DEFAULT_POLICY_PREFERENCES}
        savedKey={null}
        onSavePolicyPref={vi.fn()}
        onResetPolicyPref={vi.fn()}
        onError={vi.fn()}
      />
    ))

    expect(await findByText('Linux FS active')).toBeTruthy()
  })

  it('shows policy toggles in Web mode and disables mutating controls when controlEnabled is false', async () => {
    const current: PermissionSettingsSnapshot = {
      localMode: 'scoped',
      remoteMode: 'scoped',
      rules: [
        {
          id: 'rule-ro',
          scope: 'local',
          category: 'mcp_tool',
          action: 'allow',
          pattern: 'mcp__demo__*',
          createdAt: '2026-12-24T00:00:00Z',
        },
      ],
    }
    vi.stubGlobal('openpi', {
      getPermissionSettings: vi.fn(async () => current),
      setDefaultPermissionMode: vi.fn(async () => current),
      addPermissionRule: vi.fn(),
      deletePermissionRule: vi.fn(),
      onPermissionsChanged: vi.fn(() => () => undefined),
    })

    const prefs = {
      preApplyReview: false,
      sandboxNetworkEgress: false,
      sandboxStrictHomeReads: true,
    }
    setRuntimeCapabilities({ isWebMode: true, controlEnabled: true })
    const writable = render(() => (
      <PermissionsSection
        policyPrefs={prefs}
        savedKey={null}
        onSavePolicyPref={vi.fn()}
        onResetPolicyPref={vi.fn()}
        onError={vi.fn()}
      />
    ))
    const strictSwitch = (await writable.findByRole('switch', {
      name: /Restrict agent reads from personal folders/i,
    })) as HTMLButtonElement
    expect(strictSwitch.disabled).toBe(false)
    expect(strictSwitch.getAttribute('aria-checked')).toBe('true')
    writable.unmount()

    setRuntimeCapabilities({ isWebMode: true, controlEnabled: false })
    const ro = render(() => (
      <PermissionsSection
        policyPrefs={prefs}
        savedKey={null}
        onSavePolicyPref={vi.fn()}
        onResetPolicyPref={vi.fn()}
        onError={vi.fn()}
      />
    ))
    const roSwitch = (await ro.findByRole('switch', {
      name: /Restrict agent reads from personal folders/i,
    })) as HTMLButtonElement
    const roReset = ro.getByTitle('Reset to default') as HTMLButtonElement
    const roLocal = ro.getByLabelText('This computer permission mode') as HTMLSelectElement
    const roRemote = ro.getByLabelText('Remote permission mode') as HTMLSelectElement
    expect(roSwitch.disabled).toBe(true)
    expect(roReset.disabled).toBe(true)
    expect(roLocal.disabled).toBe(true)
    expect(roRemote.disabled).toBe(true)

    fireEvent.click(ro.getByText('Advanced'))
    fireEvent.click((await ro.findAllByText('Open'))[0])
    const actionSel = (await ro.findByLabelText('MCP tools action')) as HTMLSelectElement
    const patternInput = ro.getByPlaceholderText(/mcp__github__/i) as HTMLInputElement
    const addBtn = ro.getByText('Add') as HTMLButtonElement
    const removeBtn = ro.getByLabelText('Remove rule mcp__demo__*') as HTMLButtonElement
    fireEvent.input(patternInput, { target: { value: 'mcp__test__*' } })
    expect(actionSel.disabled).toBe(true)
    expect(patternInput.disabled).toBe(true)
    expect(addBtn.disabled).toBe(true)
    expect(removeBtn.disabled).toBe(true)
  })
})
