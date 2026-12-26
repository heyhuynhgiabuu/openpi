import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import type { RunningRemoteServer } from '../server/remote/server'
import type { SessionIndexStore } from '../server/session/sessionIndex'
import { startDevPreviewProxy, type RunningDevPreviewProxy } from './devPreviewProxy'
import { DevPreviewStore, type DevPreviewRuntimeInfo } from './devPreviewStore'
import { buildDevPreviewRpcMethods } from './rpc/devPreviewMethods'
import type { RpcMethodSpec } from './rpc/types'
import type { DevPreviewConfig } from './runtimeTypes'

export interface DevPreviewLifecycle {
  readonly methods: ReadonlyArray<[string, RpcMethodSpec]>
  startProxy(activeDaemonPorts: {
    readonly primaryPort?: number
    readonly localPort?: number
  }): Promise<number | undefined>
  attachToServer(
    started: { readonly server: RunningRemoteServer; readonly localPort?: number },
    primaryIsTcp: boolean
  ): Promise<{ readonly server: RunningRemoteServer; readonly previewPort?: number }>
  stop(): Promise<void>
}

export function createDevPreviewLifecycle(deps: {
  readonly db: SqliteDatabase
  readonly dataDir: string
  readonly sessionIndex: SessionIndexStore
  readonly getDb: () => SqliteDatabase | undefined
  readonly preview?: DevPreviewConfig
}): DevPreviewLifecycle {
  const store = new DevPreviewStore(deps.db)
  let proxy: RunningDevPreviewProxy | null = null
  const blockedPorts = new Set<number>()

  const getRuntimeInfo = (): DevPreviewRuntimeInfo =>
    proxy
      ? { enabled: true, baseDomain: proxy.baseDomain, previewPort: proxy.port }
      : {
          enabled: false,
          baseDomain: deps.preview?.baseDomain ?? null,
          previewPort: null,
        }

  const methods = buildDevPreviewRpcMethods({
    store,
    dataDir: deps.dataDir,
    sessionIndex: deps.sessionIndex,
    getDb: deps.getDb,
    getBlockedPorts: () => blockedPorts,
    getRuntimeInfo,
  })

  const startProxy = async (activeDaemonPorts: {
    readonly primaryPort?: number
    readonly localPort?: number
  }): Promise<number | undefined> => {
    if (activeDaemonPorts.primaryPort && activeDaemonPorts.primaryPort > 0) {
      blockedPorts.add(activeDaemonPorts.primaryPort)
    }
    if (activeDaemonPorts.localPort && activeDaemonPorts.localPort > 0) {
      blockedPorts.add(activeDaemonPorts.localPort)
    }
    if (!deps.preview) return undefined
    if (deps.preview.port > 0 && blockedPorts.has(deps.preview.port)) {
      throw new Error(
        `previewPort (${deps.preview.port}) collides with an active daemon listener port`
      )
    }
    const started = await startDevPreviewProxy({
      port: deps.preview.port,
      baseDomain: deps.preview.baseDomain,
      cfAccess: deps.preview.cfAccess,
      store,
      getBlockedPorts: () => blockedPorts,
    })
    if (blockedPorts.has(started.port)) {
      await started.stop().catch(() => undefined)
      throw new Error(`previewPort (${started.port}) collides with an active daemon listener port`)
    }
    blockedPorts.add(started.port)
    proxy = started
    return started.port
  }

  const stop = async (): Promise<void> => {
    const current = proxy
    proxy = null
    if (current) await current.stop()
  }

  return {
    methods,
    startProxy,
    async attachToServer(started, primaryIsTcp) {
      let previewPort: number | undefined
      try {
        previewPort = await startProxy({
          primaryPort: primaryIsTcp ? started.server.port : undefined,
          localPort: started.localPort,
        })
      } catch (error) {
        await started.server.stop().catch(() => undefined)
        throw error
      }
      return {
        previewPort,
        server: {
          port: started.server.port,
          socketPath: started.server.socketPath,
          stop: async () => {
            await stop().catch(() => undefined)
            await started.server.stop()
          },
        },
      }
    },
    stop,
  }
}
