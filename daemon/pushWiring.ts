import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import type { RemoteAuth } from '../server/remote/auth'
import { validateVapidSubject } from '../server/remote/webPushCrypto'
import type { CredentialCipher } from '../server/services/credentials/credentialStore'
import type { NotificationCapture } from '../server/session/notificationCapture'
import { PushService } from './pushService'
import { PushStore } from './pushStore'
import { buildPushRpcMethods } from './rpc/pushMethods'
import type { RpcMethodSpec } from './rpc/types'
import type { DaemonUiEventController } from './runtimeUiEvents'

export interface DaemonPushWiring {
  readonly methods: ReadonlyArray<[string, RpcMethodSpec]>
  readonly notifyInbox: (input: NotificationCapture) => void
  readonly close: () => void
}

export function createDaemonPushWiring(params: {
  readonly db: SqliteDatabase
  readonly cipher: CredentialCipher
  readonly auth: RemoteAuth
  readonly uiEvents: DaemonUiEventController
  readonly allowedOrigins: readonly string[]
  readonly log?: (level: 'info' | 'warn' | 'error', text: string) => void
}): DaemonPushWiring {
  const store = new PushStore(params.db, params.cipher)
  const service = new PushService({
    store,
    vapidSubject: validateVapidSubject(params.allowedOrigins),
    isGatePending: (gateId) => params.uiEvents.isPending(gateId),
    log: params.log,
  })
  params.uiEvents.bindPushHooks({
    onOpened: (req) => service.scheduleGatePush(req),
    onDismissed: (id) => service.cancelGatePush(id),
  })
  const unsubRevoke = params.auth.onRevoke((deviceId) => {
    service.dropDevice(deviceId)
  })
  const unsubRole = params.auth.onRoleChange((deviceId, role) => {
    if (role === 'viewer') service.dropDevice(deviceId)
  })
  const methods = buildPushRpcMethods({ store, service })
  return {
    methods,
    notifyInbox: (input) => service.scheduleInboxPush(input),
    close: () => {
      unsubRevoke()
      unsubRole()
      params.uiEvents.bindPushHooks(null)
      service.close()
    },
  }
}
