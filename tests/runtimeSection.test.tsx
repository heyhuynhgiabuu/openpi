import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeSection } from '../src/components/customizations/RuntimeSection'
import {
  DEFAULT_AGENT_RUNTIME,
  RUNTIME_PREF_KEY,
  loadAgentRuntime,
  parseAgentRuntime,
} from '../src/lib/runtimePreferences'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('runtimePreferences', () => {
  it('defaults to durable when unset or unreadable', () => {
    expect(DEFAULT_AGENT_RUNTIME).toBe('durable')
    expect(parseAgentRuntime(null)).toBe('durable')
    expect(parseAgentRuntime(undefined)).toBe('durable')
    expect(parseAgentRuntime('')).toBe('durable')
    expect(parseAgentRuntime('unexpected')).toBe('durable')
  })

  it('parses explicit durable and sdk preferences', () => {
    expect(parseAgentRuntime('durable')).toBe('durable')
    expect(parseAgentRuntime('sdk')).toBe('sdk')
  })

  it('loads the stored preference from window.openpi.getPref', async () => {
    const getPref = vi.fn(async () => 'sdk')
    vi.stubGlobal('openpi', { getPref })

    await expect(loadAgentRuntime()).resolves.toBe('sdk')
    expect(getPref).toHaveBeenCalledWith(RUNTIME_PREF_KEY)
  })
})

describe('RuntimeSection', () => {
  it('renders durable by default, saves sdk selection, and resets back to durable', async () => {
    const getPref = vi.fn(async () => null)
    const setPref = vi.fn(async () => undefined)
    vi.stubGlobal('openpi', { getPref, setPref })

    const onError = vi.fn()
    const { getByLabelText, queryByTitle } = render(() => <RuntimeSection onError={onError} />)
    flush()
    await Promise.resolve()
    flush()

    const select = getByLabelText('Session runtime')
    if (!(select instanceof HTMLSelectElement)) throw new Error('expected HTMLSelectElement')
    expect(select.value).toBe('durable')
    expect(queryByTitle('Reset to default')).toBeNull()

    fireEvent.change(select, { target: { value: 'sdk' } })
    flush()
    await Promise.resolve()
    flush()

    expect(select.value).toBe('sdk')
    expect(setPref).toHaveBeenCalledWith(RUNTIME_PREF_KEY, 'sdk')

    const resetButton = queryByTitle('Reset to default')
    expect(resetButton).not.toBeNull()
    if (resetButton) fireEvent.click(resetButton)
    flush()
    await Promise.resolve()
    flush()

    expect(select.value).toBe('durable')
    expect(setPref).toHaveBeenCalledWith(RUNTIME_PREF_KEY, 'durable')
    expect(onError).not.toHaveBeenCalled()
  })
})
