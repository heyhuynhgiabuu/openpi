import { z } from 'zod'
import { validatePushKeys } from '../../server/remote/webPushCrypto'
import { validatePushEndpointUrl } from '../../server/remote/webPushSender'
import type { PushService } from '../pushService'
import type { PushStore } from '../pushStore'
import { DEFAULT_RPC_MAX_BODY_BYTES, defineRpcMethod, RpcError, type RpcMethodSpec } from './types'

export interface PushRpcDeps {
  readonly store: PushStore
  readonly service: PushService
}

const emptyObjectSchema = z.object({}).strict()

const pushSubscribeSchema = z
  .object({
    endpoint: z.string().min(1).max(2048),
    keys: z
      .object({
        p256dh: z.string().min(1).max(256),
        auth: z.string().min(1).max(128),
      })
      .strict(),
  })
  .strict()

const pushUnsubscribeSchema = z
  .object({
    endpoint: z.string().min(1).max(2048).optional(),
  })
  .strict()

const pushPresenceSchema = z
  .object({
    clientId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9._-]+$/),
    visible: z.boolean(),
    focused: z.boolean(),
  })
  .strict()

export function buildPushRpcMethods(deps: PushRpcDeps): ReadonlyArray<[string, RpcMethodSpec]> {
  return [
    [
      'push.status',
      defineRpcMethod({
        access: 'read',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: emptyObjectSchema,
        handler: async (_input, context) => {
          if (context.role !== 'owner' && context.role !== 'operator') {
            return {
              supported: false,
              subscribed: false,
              vapidPublicKey: null,
              subscriptionCount: 0,
            }
          }
          const keys = await deps.store.getOrCreateVapidKeys()
          if (!keys) {
            return {
              supported: false,
              subscribed: false,
              vapidPublicKey: null,
              subscriptionCount: 0,
            }
          }
          const subscriptionCount = await deps.store.countForDevice(context.deviceId)
          return {
            supported: true,
            subscribed: subscriptionCount > 0,
            vapidPublicKey: keys.publicKey,
            subscriptionCount,
          }
        },
      }),
    ],
    [
      'push.subscribe',
      defineRpcMethod({
        access: 'gate',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: pushSubscribeSchema,
        handler: async (input, context) => {
          const endpointUrl = validatePushEndpointUrl(input.endpoint)
          if (!endpointUrl) {
            throw new RpcError(
              400,
              'invalid_push_endpoint',
              'Push endpoint must be an HTTPS URL on an allowed push service.'
            )
          }
          const validatedKeys = validatePushKeys(input.keys.p256dh, input.keys.auth)
          if (!validatedKeys) {
            throw new RpcError(
              400,
              'invalid_push_keys',
              'Push subscription keys must be valid P-256 ECDH / auth values.'
            )
          }
          const vapid = await deps.store.getOrCreateVapidKeys()
          if (!vapid) {
            throw new RpcError(
              503,
              'push_unavailable',
              'Web Push is unavailable because daemon credential encryption is locked.'
            )
          }
          const saved = await deps.store.upsertSubscription({
            deviceId: context.deviceId,
            endpoint: endpointUrl.toString(),
            p256dh: validatedKeys.p256dh,
            auth: validatedKeys.auth,
          })
          if (!saved.ok) {
            throw new RpcError(
              429,
              saved.reason === 'device_limit'
                ? 'push_device_limit_reached'
                : 'push_global_limit_reached',
              'Push subscription limit reached.'
            )
          }
          return { ok: true, vapidPublicKey: vapid.publicKey }
        },
      }),
    ],
    [
      'push.unsubscribe',
      defineRpcMethod({
        access: 'gate',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: pushUnsubscribeSchema,
        handler: async (input, context) => {
          if (input.endpoint) {
            await deps.store.removeByEndpoint(context.deviceId, input.endpoint)
          } else {
            await deps.store.removeByDevice(context.deviceId)
          }
          return { ok: true }
        },
      }),
    ],
    [
      'push.presence',
      defineRpcMethod({
        access: 'read',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: pushPresenceSchema,
        handler: (input, context) => {
          deps.service.updatePresence({
            deviceId: context.deviceId,
            role: context.role,
            clientId: input.clientId,
            visible: input.visible,
            focused: input.focused,
          })
          return { ok: true }
        },
      }),
    ],
    [
      'push.test',
      defineRpcMethod({
        access: 'gate',
        maxBodyBytes: DEFAULT_RPC_MAX_BODY_BYTES,
        schema: emptyObjectSchema,
        handler: async (_input, context) => {
          const vapid = await deps.store.getOrCreateVapidKeys()
          if (!vapid) {
            throw new RpcError(
              503,
              'push_unavailable',
              'Web Push is unavailable because daemon credential encryption is locked.'
            )
          }
          const count = await deps.store.countForDevice(context.deviceId)
          if (count === 0) {
            throw new RpcError(
              404,
              'no_push_subscription',
              'No push subscription is registered for this device.'
            )
          }
          return deps.service.sendTestPush(context.deviceId)
        },
      }),
    ],
  ]
}
