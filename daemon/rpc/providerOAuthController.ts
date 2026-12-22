import { z } from 'zod'
import type { SseHub } from '../../electron/remote/sse'
import type { DurableMainHost } from '../../electron/session/durableMainTypes'
import {
  loginProviderSchema,
  resolveProviderPromptSchema,
  type ProviderLoginEvent,
} from '../../src/lib/ipc'
import { createRpcBuilders } from './configMethods'
import { RpcError, type RpcMethodSpec } from './types'

export const PROVIDER_LOGIN_TIMEOUT_MS = 5 * 60_000

export interface DaemonProviderOAuthDeps {
  readonly host: Pick<DurableMainHost, 'providers'>
  readonly hub: Pick<SseHub, 'hasGlobalDeviceClient' | 'sendToDevice'>
  readonly timeoutMs?: number
}

export interface DaemonProviderOAuthController {
  readonly methods: ReadonlyArray<[string, RpcMethodSpec]>
  handleLoginEvent(event: ProviderLoginEvent): void
  handleLoginSettled(providerId: string): void
  getPendingEventsForDevice(deviceId: number): ReadonlyArray<{ type: string; data: unknown }>
  dropDevice(deviceId: number): void
  close(): void
}

interface ActiveProviderLogin {
  readonly deviceId: number
  readonly providerId: string
  timer: NodeJS.Timeout
  lastReplayableEvent: ProviderLoginEvent | null
}

function isReplayableEvent(event: ProviderLoginEvent): boolean {
  return (
    event.type === 'auth' ||
    event.type === 'device_code' ||
    event.type === 'prompt' ||
    event.type === 'select'
  )
}

export function createDaemonProviderOAuthController(
  deps: DaemonProviderOAuthDeps
): DaemonProviderOAuthController {
  const { mutate } = createRpcBuilders()
  const timeoutMs = deps.timeoutMs ?? PROVIDER_LOGIN_TIMEOUT_MS
  const logoutsInFlight = new Set<string>()
  let active: ActiveProviderLogin | null = null

  const clearActive = (): ActiveProviderLogin | null => {
    const prev = active
    active = null
    if (prev) clearTimeout(prev.timer)
    return prev
  }

  const startTimer = (deviceId: number, providerId: string): NodeJS.Timeout => {
    const timer = setTimeout(() => {
      if (!active || active.deviceId !== deviceId || active.providerId !== providerId) return
      clearActive()
      deps.host.providers.cancelProviderLogin(providerId)
      deps.hub.sendToDevice(deviceId, 'provider_login_event', {
        type: 'error',
        message: 'Sign-in timed out. Please try again.',
      } satisfies ProviderLoginEvent)
    }, timeoutMs)
    timer.unref?.()
    return timer
  }

  const handleLoginEvent = (event: ProviderLoginEvent): void => {
    if (!active) return
    const targetDeviceId = active.deviceId
    if (isReplayableEvent(event)) active.lastReplayableEvent = event
    deps.hub.sendToDevice(targetDeviceId, 'provider_login_event', event)
    if (event.type === 'success' || event.type === 'error') {
      clearActive()
    }
  }

  const handleLoginSettled = (providerId: string): void => {
    if (active?.providerId === providerId) clearActive()
  }

  const methods: ReadonlyArray<[string, RpcMethodSpec]> = [
    [
      'providers.login',
      mutate(loginProviderSchema.strict(), ({ providerId }, context) => {
        if (!deps.hub.hasGlobalDeviceClient(context.deviceId)) {
          throw new RpcError(409, 'sse_not_connected', 'Live event stream is not connected')
        }
        if (logoutsInFlight.has(providerId)) {
          throw new RpcError(409, 'logout_in_progress', 'Provider sign-out is in progress')
        }
        if (active && active.deviceId !== context.deviceId) {
          throw new RpcError(
            409,
            'login_in_progress',
            'Another device is already signing in to a provider'
          )
        }
        clearActive()
        active = {
          deviceId: context.deviceId,
          providerId,
          timer: startTimer(context.deviceId, providerId),
          lastReplayableEvent: null,
        }
        deps.host.providers.loginProvider(providerId)
        return { started: true }
      }),
    ],
    [
      'providers.resolvePrompt',
      mutate(resolveProviderPromptSchema.strict(), ({ providerId, value }, context) => {
        if (!active) {
          throw new RpcError(409, 'no_active_login', 'No provider sign-in is in progress')
        }
        if (active.deviceId !== context.deviceId) {
          throw new RpcError(403, 'forbidden', 'Sign-in belongs to another device')
        }
        if (active.providerId !== providerId) {
          throw new RpcError(409, 'no_active_login', 'Provider sign-in mismatch')
        }
        if (
          active.lastReplayableEvent?.type === 'prompt' ||
          active.lastReplayableEvent?.type === 'select'
        ) {
          active.lastReplayableEvent = null
        }
        deps.host.providers.resolveProviderPrompt(providerId, value)
        return { ok: true }
      }),
    ],
    [
      'providers.cancelLogin',
      mutate(
        z.object({ providerId: z.string().min(1).optional() }).strict(),
        ({ providerId }, context) => {
          if (!active) return { ok: true }
          if (active.deviceId !== context.deviceId) {
            throw new RpcError(403, 'forbidden', 'Sign-in belongs to another device')
          }
          if (providerId && active.providerId !== providerId) return { ok: true }
          clearActive()
          deps.host.providers.cancelProviderLogin(providerId)
          return { ok: true }
        }
      ),
    ],
    [
      'providers.logout',
      mutate(z.object({ providerId: z.string().min(1) }).strict(), async ({ providerId }, ctx) => {
        if (logoutsInFlight.has(providerId)) {
          throw new RpcError(409, 'logout_in_progress', 'Provider sign-out is already in progress')
        }
        if (active?.providerId === providerId) {
          if (active.deviceId !== ctx.deviceId) {
            throw new RpcError(
              409,
              'login_in_progress',
              'Provider sign-in is in progress on another device'
            )
          }
          clearActive()
          deps.host.providers.cancelProviderLogin(providerId)
        }
        logoutsInFlight.add(providerId)
        try {
          await deps.host.providers.logoutProvider(providerId)
          return { ok: true }
        } finally {
          logoutsInFlight.delete(providerId)
        }
      }),
    ],
  ]

  return {
    methods,
    handleLoginEvent,
    handleLoginSettled,
    getPendingEventsForDevice(deviceId: number) {
      if (!active || active.deviceId !== deviceId || !active.lastReplayableEvent) return []
      return [{ type: 'provider_login_event', data: active.lastReplayableEvent }]
    },
    dropDevice(deviceId: number): void {
      if (active?.deviceId !== deviceId) return
      clearActive()
      deps.host.providers.cancelProviderLogin()
    },
    close(): void {
      clearActive()
      deps.host.providers.cancelAllLogins()
    },
  }
}
