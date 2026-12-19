import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CustomizationsModal } from '../src/components/customizations/CustomizationsModal'
import { clearAppliedPaletteTracking } from '../src/lib/appearancePreferences'

let originalScrollTo: typeof Element.prototype.scrollTo | undefined

beforeAll(() => {
  originalScrollTo = Element.prototype.scrollTo
  if (!Element.prototype.scrollTo) {
    Element.prototype.scrollTo = () => {}
  }
})

afterAll(() => {
  if (originalScrollTo) Element.prototype.scrollTo = originalScrollTo
  else Reflect.deleteProperty(Element.prototype, 'scrollTo')
})

function stubOpenpi(overrides: Record<string, unknown> = {}) {
  const saveSettings = vi.fn(async () => undefined)
  const getSettings = vi.fn(async () => ({
    globalPath: '~/.pi/agent/settings.json',
    projectPath: '/ws/.pi/settings.json',
    global: { compaction: { enabled: true }, retry: { maxRetries: 3 } },
    project: {},
    effective: { compaction: { enabled: true }, retry: { maxRetries: 3 } },
  }))
  Object.defineProperty(window, 'openpi', {
    configurable: true,
    value: {
      getCustomizations: vi.fn(async () => ({
        items: [],
        diagnostics: [],
        workspaceTrusted: true,
      })),
      getSettings,
      saveSettings,
      getModels: vi.fn(async () => []),
      listSubagentPresets: vi.fn(async () => []),
      getPref: vi.fn(async () => null),
      setPref: vi.fn(async () => undefined),
      getPermissionSettings: vi.fn(async () => ({
        localMode: 'scoped',
        remoteMode: 'strict',
        rules: [],
      })),
      onPermissionsChanged: vi.fn(() => () => undefined),
      getNetworkProxyStatus: vi.fn(async () => ({
        mode: 'system',
        proxyRules: null,
        proxyBypassRules: null,
        envSources: [],
        warnings: [],
      })),
      readThemeTokens: vi.fn(async () => null),
      ...overrides,
    },
  })
  return { saveSettings, getSettings }
}

function renderModal(onClose = vi.fn(), initialTab?: 'models' | 'appearance' | 'keybindings') {
  return render(() => (
    <CustomizationsModal
      open
      appName="OpenPi"
      appVersionLabel="v0.9.0"
      models={[]}
      currentModel={null}
      onSelectModel={vi.fn()}
      onClose={onClose}
      onError={vi.fn()}
      cwd="/ws"
      initialTab={initialTab}
      initialTabNonce={initialTab ? 1 : undefined}
    />
  ))
}

afterEach(() => {
  cleanup()
  clearAppliedPaletteTracking()
  Reflect.deleteProperty(window, 'openpi')
})

describe('CustomizationsModal navigation, search, Escape & race safety', () => {
  it('opens on General, navigates search results with Arrow keys/Enter, and enforces Escape order', async () => {
    stubOpenpi()
    const onClose = vi.fn()
    renderModal(onClose)
    await flush()
    await vi.waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'General' })).toBeTruthy()
    )

    const searchInput = screen.getByPlaceholderText('Search settings')
    fireEvent.input(searchInput, { target: { value: 'network' } })
    await flush()
    const rows = document.querySelectorAll('.osp-search-row')
    expect(rows.length).toBeGreaterThanOrEqual(2)
    expect(rows[0]?.classList.contains('is-active')).toBe(true)

    fireEvent.keyDown(searchInput, { key: 'ArrowDown' })
    fireEvent.keyUp(searchInput, { key: 'ArrowDown' })
    await flush()
    expect(rows[1]?.classList.contains('is-active')).toBe(true)

    fireEvent.keyDown(searchInput, { key: 'ArrowUp' })
    fireEvent.keyUp(searchInput, { key: 'ArrowUp' })
    await flush()
    expect(rows[0]?.classList.contains('is-active')).toBe(true)

    // First Escape clears search without closing modal.
    fireEvent.keyDown(searchInput, { key: 'Escape' })
    fireEvent.keyUp(searchInput, { key: 'Escape' })
    await flush()
    expect(onClose).not.toHaveBeenCalled()
    await vi.waitFor(() => expect((searchInput as HTMLInputElement).value).toBe(''))

    // Jumping to "conversation width" auto-expands Advanced Settings in Appearance.
    fireEvent.input(searchInput, { target: { value: 'conversation width' } })
    await flush()
    fireEvent.keyDown(searchInput, { key: 'Enter' })
    fireEvent.keyUp(searchInput, { key: 'Enter' })
    await flush()
    await vi.waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'Appearance' })).toBeTruthy()
    )
    await vi.waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: 'Chat Layout' })).toBeTruthy()
    )

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    fireEvent.keyUp(screen.getByRole('dialog'), { key: 'Escape' })
    await flush()
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('cancels KeybindingsPane recording on Escape without dismissing the modal', async () => {
    stubOpenpi()
    const onClose = vi.fn()
    renderModal(onClose, 'keybindings')
    await flush()
    await vi.waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'Keyboard Shortcuts' })).toBeTruthy()
    )

    const recordBtn = (await screen.findAllByTitle('Click to change keybinding'))[0]
    expect(recordBtn).toBeTruthy()
    fireEvent.click(recordBtn as HTMLElement)
    await flush()
    expect(screen.getByText('Press keys…')).toBeTruthy()

    fireEvent.keyDown(window, { key: 'Escape' })
    await flush()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByText('Press keys…')).toBeNull()
  })

  it('preserves Project scope and flushes pending save on Models -> Runtime switch', async () => {
    const { saveSettings } = stubOpenpi()
    renderModal(vi.fn(), 'models')
    await flush()
    await vi.waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'Models' })).toBeTruthy()
    )

    fireEvent.click(screen.getByRole('tab', { name: 'Project' }))
    await flush()
    await vi.waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Project' }).getAttribute('aria-selected')).toBe(
        'true'
      )
    )

    const cadenceInput = await screen.findByLabelText('Orchestrator review cadence in turns')
    fireEvent.input(cadenceInput, { target: { value: '12' } })
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'Runtime' }))
    await flush()
    await vi.waitFor(() => expect(saveSettings).toHaveBeenCalledWith('project', expect.anything()))
    expect(screen.getByRole('tab', { name: 'Project' }).getAttribute('aria-selected')).toBe('true')
  })

  it('hides stale scope fields while switching global -> project so old values cannot write', async () => {
    let resolveProject: ((v: unknown) => void) | undefined
    let calls = 0
    const getSettings = vi.fn(() => {
      calls += 1
      if (calls === 1) {
        return Promise.resolve({
          globalPath: '~/.pi/agent/settings.json',
          projectPath: '/ws/.pi/settings.json',
          global: { orchestrator: { reviewCadence: 9 } },
          project: {},
          effective: { orchestrator: { reviewCadence: 9 } },
        })
      }
      return new Promise((resolve) => {
        resolveProject = resolve
      })
    })
    stubOpenpi({ getSettings })
    renderModal(vi.fn(), 'models')
    await flush()
    await screen.findByLabelText('Orchestrator review cadence in turns')

    fireEvent.click(screen.getByRole('tab', { name: 'Project' }))
    await flush()
    expect(screen.queryByLabelText('Orchestrator review cadence in turns')).toBeNull()
    expect(screen.getByText('Loading…')).toBeTruthy()

    resolveProject?.({
      globalPath: '~/.pi/agent/settings.json',
      projectPath: '/ws/.pi/settings.json',
      global: { orchestrator: { reviewCadence: 9 } },
      project: {},
      effective: { orchestrator: { reviewCadence: 9 } },
    })
    await screen.findByLabelText('Orchestrator review cadence in turns')
  })

  it('serializes in-flight global save before ThemesPane Apply reads settings', async () => {
    const events: string[] = []
    let releaseFirstSave: (() => void) | undefined
    const saveSettings = vi.fn((_scope: string, next: Record<string, unknown>) => {
      if ('theme' in next) {
        events.push('save:theme')
        return Promise.resolve()
      }
      events.push('save:models')
      return new Promise<void>((resolve) => {
        releaseFirstSave = resolve
      })
    })
    const getSettings = vi.fn(async () => {
      events.push('getSettings')
      return {
        globalPath: '~/.pi/agent/settings.json',
        projectPath: '/ws/.pi/settings.json',
        global: { orchestrator: { reviewCadence: 5 } },
        project: {},
        effective: { orchestrator: { reviewCadence: 5 } },
      }
    })
    stubOpenpi({
      saveSettings,
      getSettings,
      getCustomizations: vi.fn(async () => ({
        items: [
          {
            name: 'catppuccin',
            type: 'themes',
            scope: 'user',
            path: '/tmp/catppuccin.json',
            enabled: true,
          },
        ],
        diagnostics: [],
        workspaceTrusted: true,
      })),
      readThemeColors: vi.fn(async () => null),
    })

    renderModal(vi.fn(), 'models')
    await flush()
    const cadenceInput = await screen.findByLabelText('Orchestrator review cadence in turns')
    fireEvent.input(cadenceInput, { target: { value: '15' } })
    await flush()

    // Switch immediately to Appearance (starts unawaited flushPendingSave -> save:models).
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }))
    await flush()
    const applyBtn = await screen.findByRole('button', { name: 'Apply catppuccin theme' })
    fireEvent.click(applyBtn)
    await flush()

    expect(events).toContain('save:models')
    expect(events).not.toContain('save:theme')

    releaseFirstSave?.()
    await vi.waitFor(() => expect(events).toContain('save:theme'))
    expect(events.indexOf('save:models')).toBeLessThan(events.indexOf('save:theme'))
  })
})
