import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { createDaemonProviderOAuthController } from '../daemon/rpc/providerOAuthController'
import { GateRegistry } from '../server/remote/gates'
import { SseHub } from '../server/remote/sse'
import { createProviderOAuthFlow } from '../server/session/providerOAuthFlow'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import { loginProvider } from '../src/components/providers/providerActions'
import type { LoginPhase } from '../src/components/providers/providerHelpers'
import type { ProviderLoginEvent } from '../src/lib/ipc'

describe('daemon provider OAuth controller & providerActions error handling', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('enforces single-owner 409, SSE presence, prompt replay, clear on resolve, and cleanup on settle/revoke/timeout', async () => {
    vi.useFakeTimers()
    const sent: Array<{ deviceId: number; type: string; data: ProviderLoginEvent }> = []
    const connected = new Set<number>([1, 2])
    const cancelProviderLogin = vi.fn()
    const resolveProviderPrompt = vi.fn()
    const loginProviderSpy = vi.fn()
    const logoutProvider = vi.fn(async () => undefined)
    const cancelAllLogins = vi.fn()

    const controller = createDaemonProviderOAuthController({
      host: {
        providers: {
          loginProvider: loginProviderSpy,
          cancelProviderLogin,
          resolveProviderPrompt,
          logoutProvider,
          cancelAllLogins,
        },
      } as unknown as Pick<DurableMainHost, 'providers'>,
      hub: {
        hasGlobalDeviceClient: (id) => connected.has(id),
        sendToDevice: (deviceId, type, data) => {
          sent.push({ deviceId, type, data: data as ProviderLoginEvent })
        },
      },
      timeoutMs: 500,
    })

    const rpc = createRpcDispatcher({
      methods: new Map(controller.methods),
      isControlEnabled: () => true,
      resolveDeviceRole: async () => 'owner',
    })

    // No global SSE client -> 409.
    expect(
      (await rpc.dispatch('providers.login', { providerId: 'anthropic' }, { deviceId: 9 })).status
    ).toBe(409)

    // Device 1 starts login.
    expect(
      (await rpc.dispatch('providers.login', { providerId: 'anthropic' }, { deviceId: 1 })).status
    ).toBe(200)
    expect(loginProviderSpy).toHaveBeenCalledWith('anthropic')

    // Device 2 gets 409 login_in_progress, 403 on resolvePrompt/cancelLogin, 409 on logout.
    expect(
      (await rpc.dispatch('providers.login', { providerId: 'anthropic' }, { deviceId: 2 })).status
    ).toBe(409)
    expect(
      (
        await rpc.dispatch(
          'providers.resolvePrompt',
          { providerId: 'anthropic', value: 'code' },
          { deviceId: 2 }
        )
      ).status
    ).toBe(403)
    expect(
      (await rpc.dispatch('providers.cancelLogin', { providerId: 'anthropic' }, { deviceId: 2 }))
        .status
    ).toBe(403)
    expect(
      (await rpc.dispatch('providers.logout', { providerId: 'anthropic' }, { deviceId: 2 })).status
    ).toBe(409)

    // Prompt event is cached for Device 1 reconnect replay and NOT exposed to Device 2.
    const promptEvent: ProviderLoginEvent = {
      type: 'prompt',
      message: 'Paste code',
      placeholder: 'code',
    }
    controller.handleLoginEvent(promptEvent)
    expect(controller.getPendingEventsForDevice(1)).toEqual([
      { type: 'provider_login_event', data: promptEvent },
    ])
    expect(controller.getPendingEventsForDevice(2)).toEqual([])

    // Resolving prompt clears replay cache so reconnect does not re-prompt.
    expect(
      (
        await rpc.dispatch(
          'providers.resolvePrompt',
          { providerId: 'anthropic', value: 'abc' },
          { deviceId: 1 }
        )
      ).status
    ).toBe(200)
    expect(resolveProviderPrompt).toHaveBeenCalledWith('anthropic', 'abc')
    expect(controller.getPendingEventsForDevice(1)).toEqual([])

    // onSettled clears ownership even without success/error event.
    controller.handleLoginSettled('anthropic')
    expect(
      (await rpc.dispatch('providers.login', { providerId: 'openai' }, { deviceId: 2 })).status
    ).toBe(200)

    // Timeout releases ownership and notifies owning device.
    await vi.advanceTimersByTimeAsync(501)
    expect(cancelProviderLogin).toHaveBeenCalledWith('openai')
    expect(sent.at(-1)).toEqual({
      deviceId: 2,
      type: 'provider_login_event',
      data: { type: 'error', message: 'Sign-in timed out. Please try again.' },
    })

    // Device revoke cancels active login.
    await rpc.dispatch('providers.login', { providerId: 'anthropic' }, { deviceId: 1 })
    controller.dropDevice(1)
    expect(cancelProviderLogin).toHaveBeenCalled()
    expect(
      (await rpc.dispatch('providers.login', { providerId: 'anthropic' }, { deviceId: 2 })).status
    ).toBe(200)

    controller.close()
    expect(cancelAllLogins).toHaveBeenCalled()
  })

  it('surfaces RPC rejections in providerActions.loginProvider instead of staying stuck connecting', async () => {
    const originalOpenpi = (window as unknown as { openpi?: unknown }).openpi
    const phases: LoginPhase[] = []
    ;(window as unknown as { openpi: Record<string, unknown> }).openpi = {
      loginProvider: vi.fn(async () => {
        throw new Error('Another device is already signing in')
      }),
    }
    try {
      const ok = await loginProvider('anthropic', (p) => phases.push(p))
      expect(ok).toBe(false)
      expect(phases).toEqual([
        { phase: 'connecting', providerId: 'anthropic', message: 'Starting sign-in…' },
        {
          phase: 'error',
          providerId: 'anthropic',
          message: 'Another device is already signing in',
        },
      ])
    } finally {
      ;(window as unknown as { openpi?: unknown }).openpi = originalOpenpi
    }
  })

  it('isolates SseHub sendToDevice, hasGlobalDeviceClient, and pending event replay to global streams of the target device', () => {
    const makeRes = () => {
      const ee = new EventEmitter()
      const chunks: string[] = []
      const res = Object.assign(ee, {
        writableLength: 0,
        write: (data: string) => {
          chunks.push(data)
          return true
        },
        destroy: () => {
          ee.emit('close')
        },
      })
      return { res: res as unknown as ServerResponse, chunks }
    }

    const pendingPrompt: ProviderLoginEvent = { type: 'prompt', message: 'Enter code' }
    const hub = new SseHub(new GateRegistry(), Date.now, undefined, undefined, undefined, {
      getPendingDeviceEvents: (deviceId) =>
        deviceId === 1 ? [{ type: 'provider_login_event', data: pendingPrompt }] : [],
    })

    const dev1Pinned = makeRes()
    const dev2Global = makeRes()
    hub.attachConversation(dev1Pinned.res, 1, 42)
    hub.attachMultiplexed(dev2Global.res, 2, { conversationId: null })

    expect(hub.hasGlobalDeviceClient(1)).toBe(false)
    expect(hub.hasGlobalDeviceClient(2)).toBe(true)
    expect(dev1Pinned.chunks.join('')).not.toContain('provider_login_event')
    expect(dev2Global.chunks.join('')).not.toContain('provider_login_event')

    const dev1Global = makeRes()
    hub.attachMultiplexed(dev1Global.res, 1, { conversationId: null })
    expect(hub.hasGlobalDeviceClient(1)).toBe(true)
    expect(dev1Global.chunks.join('')).toContain('provider_login_event')
    expect(dev1Global.chunks.join('')).toContain('Enter code')

    hub.sendToDevice(1, 'side_question_event', { requestId: 'r1', type: 'delta', delta: 'secret' })
    expect(dev1Global.chunks.join('')).toContain('secret')
    expect(dev1Pinned.chunks.join('')).not.toContain('secret')
    expect(dev2Global.chunks.join('')).not.toContain('secret')

    hub.stop()
  })

  it('blocks login during logout, waits for cancelled login settlement via providerOAuthFlow, preserves auth replay across progress, and enforces controlEnabled', async () => {
    const events: string[] = []
    let finishLogin: (() => void) | null = null
    let settledCount = 0
    let oauthCtrl: ReturnType<typeof createDaemonProviderOAuthController> | null = null
    const flow = createProviderOAuthFlow({
      getModelsRuntime: async () => ({
        loginOAuth: async (_providerId, interaction) => {
          interaction.notify({ type: 'auth_url', url: 'https://auth.example.test/start' })
          interaction.notify({ type: 'progress', message: 'Waiting…' })
          await new Promise<void>((resolve) => {
            finishLogin = resolve
          })
          events.push('login-committed')
        },
      }),
      emitLoginEvent: (event) => oauthCtrl?.handleLoginEvent(event),
      onSettled: (providerId) => {
        settledCount += 1
        oauthCtrl?.handleLoginSettled(providerId)
      },
    })

    let controlEnabled = false
    oauthCtrl = createDaemonProviderOAuthController({
      host: {
        providers: {
          loginProvider: (id: string) => flow.loginProvider(id),
          cancelProviderLogin: (id?: string) => flow.cancelProviderLogin(id),
          resolveProviderPrompt: (id: string, val: string) => flow.resolveProviderPrompt(id, val),
          logoutProvider: async (id: string) => {
            flow.cancelProviderLogin(id)
            await flow.waitForLoginSettled(id)
            events.push('logout-cleared')
          },
          cancelAllLogins: () => flow.cancelAllLogins(),
        },
      } as unknown as Pick<DurableMainHost, 'providers'>,
      hub: {
        hasGlobalDeviceClient: () => true,
        sendToDevice: () => undefined,
      },
    })
    const rpc = createRpcDispatcher({
      methods: new Map(oauthCtrl.methods),
      isControlEnabled: () => controlEnabled,
      resolveDeviceRole: async () => 'owner',
    })

    expect(
      (await rpc.dispatch('providers.login', { providerId: 'anthropic' }, { deviceId: 1 })).status
    ).toBe(403)
    controlEnabled = true

    expect(
      (await rpc.dispatch('providers.login', { providerId: 'anthropic' }, { deviceId: 1 })).status
    ).toBe(200)
    await vi.waitFor(() => expect(finishLogin).not.toBeNull())
    expect(oauthCtrl.getPendingEventsForDevice(1)).toEqual([
      {
        type: 'provider_login_event',
        data: { type: 'auth', url: 'https://auth.example.test/start' },
      },
    ])

    const logoutPromise = rpc.dispatch(
      'providers.logout',
      { providerId: 'anthropic' },
      { deviceId: 1 }
    )
    // Concurrent login from another device is rejected with 409 logout_in_progress while logout awaits settlement.
    const racingLogin = await rpc.dispatch(
      'providers.login',
      { providerId: 'anthropic' },
      { deviceId: 2 }
    )
    expect(racingLogin.status).toBe(409)
    expect(racingLogin.body).toMatchObject({ error: 'logout_in_progress' })

    ;(finishLogin as unknown as () => void)()
    expect((await logoutPromise).status).toBe(200)
    expect(events).toEqual(['login-committed', 'logout-cleared'])
    expect(settledCount).toBe(0) // cancelled before finally ran on activeLogin
    oauthCtrl.close()
  })
})
