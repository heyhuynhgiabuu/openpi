import type { RemoteAuth } from '../electron/remote/auth'
import type { GateRegistry } from '../electron/remote/gates'
import type { UnifiedDatabase } from '../electron/services/unifiedDb'
import type { DurableMainHost } from '../electron/session/durableMainHost'
import type { SessionIndexStore } from '../electron/session/sessionIndex'
import type { DaemonBindSpec } from './bind'
import type { CfAccessConfig } from './cfAccess'
import type { HostConfig } from './hostConfig'
import type { HeadlessCipherSource } from './keyFile'
import type { DaemonLockHandle } from './lock'

export interface OpenPiDaemonOptions {
  readonly dataDir?: string
  readonly host?: string
  readonly port?: number
  readonly socketPath?: string
  readonly localAttachToken?: boolean
  readonly allowNonLoopback?: boolean
  readonly allowedOrigins?: readonly string[]
  readonly trustProxy?: boolean
  readonly cfAccess?: CfAccessConfig
  readonly controlEnabled?: boolean
  readonly keyFile?: string
  readonly controlSocket?: boolean
  readonly uiMode?: 'renderer' | 'pwa' | 'none'
  readonly workspaces?: readonly string[]
  readonly version?: string
  readonly shellDir?: string
  readonly webUiDir?: string
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly onExternalStop?: () => void
  readonly log?: (level: 'info' | 'warn' | 'error', text: string) => void
}

export interface RunningOpenPiDaemon {
  readonly hostConfig: HostConfig
  readonly bind: DaemonBindSpec
  readonly port: number
  readonly socketPath?: string
  readonly controlSocketPath?: string
  readonly cipherSource: HeadlessCipherSource
  readonly auth: RemoteAuth
  readonly lock: DaemonLockHandle
  readonly sessionIndex: SessionIndexStore
  readonly unifiedDb: UnifiedDatabase
  readonly durableMainHost: DurableMainHost
  readonly registry: GateRegistry
  stop(): Promise<void>
}
