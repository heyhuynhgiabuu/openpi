import { cleanup, render } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NetworkProxySection } from '../src/components/customizations/NetworkProxySection'
import type { NetworkProxyStatus } from '../src/lib/ipc'

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'openpi')
})

function stubProxyApi(impl: () => Promise<NetworkProxyStatus>) {
  Object.defineProperty(window, 'openpi', {
    configurable: true,
    value: { getNetworkProxyStatus: impl },
  })
}

describe('NetworkProxySection', () => {
  it('renders system proxy mode cleanly', async () => {
    stubProxyApi(async () => ({
      mode: 'system',
      proxyRules: null,
      proxyBypassRules: null,
      envSources: [],
      warnings: [],
    }))
    const { getByText } = render(() => <NetworkProxySection onError={vi.fn()} />)
    await flush()
    await vi.waitFor(() => expect(getByText('System')).toBeTruthy())
  })

  it('renders custom proxy rules, bypass list, env sources, and warnings', async () => {
    stubProxyApi(async () => ({
      mode: 'fixed_servers',
      proxyRules: 'http=http://proxy.corp:8080;https=http://proxy.corp:8443',
      proxyBypassRules: '<local>,localhost,127.0.0.1',
      envSources: ['HTTP_PROXY', 'NO_PROXY'],
      warnings: ['Ignored ALL_PROXY: embedded credentials rejected.'],
    }))
    const { container, getByText } = render(() => <NetworkProxySection onError={vi.fn()} />)
    await flush()
    await vi.waitFor(() => expect(getByText('Custom proxy')).toBeTruthy())
    expect(getByText('http=http://proxy.corp:8080;https=http://proxy.corp:8443')).toBeTruthy()
    expect(getByText('<local>,localhost,127.0.0.1')).toBeTruthy()
    expect([...container.querySelectorAll('.osp-pill-muted')].map((el) => el.textContent)).toEqual([
      'HTTP_PROXY',
      'NO_PROXY',
    ])
    expect(getByText('Ignored ALL_PROXY: embedded credentials rejected.')).toBeTruthy()
  })

  it('renders direct mode when no proxy is configured', async () => {
    stubProxyApi(async () => ({
      mode: 'direct',
      proxyRules: null,
      proxyBypassRules: null,
      envSources: [],
      warnings: [],
    }))
    const { getByText } = render(() => <NetworkProxySection onError={vi.fn()} />)
    await flush()
    await vi.waitFor(() => expect(getByText('Direct')).toBeTruthy())
  })

  it('handles IPC errors and recovers on Retry', async () => {
    const onError = vi.fn()
    const getNetworkProxyStatus = vi
      .fn<() => Promise<NetworkProxyStatus>>()
      .mockRejectedValueOnce(new Error('proxy unavailable'))
      .mockResolvedValueOnce({
        mode: 'direct',
        proxyRules: null,
        proxyBypassRules: null,
        envSources: [],
        warnings: [],
      })
    stubProxyApi(getNetworkProxyStatus)
    const { getByRole, getByText } = render(() => <NetworkProxySection onError={onError} />)
    await flush()
    await vi.waitFor(() => expect(getByText('Unable to read proxy status')).toBeTruthy())
    expect(onError).toHaveBeenCalledWith('proxy unavailable')

    getByRole('button', { name: 'Retry' }).click()
    await flush()
    await vi.waitFor(() => expect(getByText('Direct')).toBeTruthy())
    expect(getNetworkProxyStatus).toHaveBeenCalledTimes(2)
  })
})
