import type { RemoteAuth } from '../server/remote/auth'
import type { GateRegistry } from '../server/remote/gates'
import type { UnifiedDatabase } from '../server/services/unifiedDb'
import type { DurableMainHost } from '../server/session/durableMainHost'
import type { SessionIndexStore } from '../server/session/sessionIndex'
import type { DaemonBindSpec } from './bind'
import type { CfAccessConfig } from './cfAccess'
import type { HostConfig } from './hostConfig'
import type { HeadlessCipherSource } from './keyFile'
import type { DaemonLockHandle } from './lock'

export interface DevPreviewConfig {
  readonly port: number
  readonly baseDomain: string
  readonly cfAccess?: CfAccessConfig
}

export interface OpenPiDaemonOptions {
  readonly dataDir?: string
  readonly host?: string
  readonly port?: number
  readonly socketPath?: string
  readonly localPort?: number
  readonly localSocketPath?: string
  readonly preview?: DevPreviewConfig
  readonly localAttachToken?: boolean
  readonly allowNonLoopback?: boolean
  readonly allowedOrigins?: readonly string[]
  readonly trustProxy?: boolean
  readonly cfAccess?: CfAccessConfig
  readonly controlEnabled?: boolean
  readonly keyFile?: string
  readonly controlSocket?: boolean
  readonly uiMode?: 'renderer' | 'none'
  readonly workspaces?: readonly string[]
  readonly version?: string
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
  readonly localPort?: number
  readonly localSocketPath?: string
  readonly previewPort?: number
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
