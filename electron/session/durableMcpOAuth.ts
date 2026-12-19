import { safeStorage } from 'electron'
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import type { DurableMcpOAuthHooks } from '../pi/durable/mcpTransport'
import {
  createElectronSafeStorageCipher,
  SafeStorageCredentialStore,
} from '../services/credentials/credentialStore'
import { McpOAuthManager } from '../services/mcpOAuthManager'
import { McpOAuthStore } from '../services/mcpOAuthStore'
import { WebSearchStore } from '../services/webSearchStore'
import { runStartupAuthSync } from './durableAuthSync'
import type { SessionIndexStore } from './sessionIndex'

/** Lazy credential, startup auth sync, and desktop-only MCP OAuth host on `openpi.sqlite`. */
export function createDurableAuthHosts(deps: {
  db: SqliteDatabase
  sessionIndex: SessionIndexStore
  getAgentDir: () => string
  isClosed: () => boolean
  assertOpen: () => void
  log: (level: 'info' | 'warn' | 'error', text: string) => void
}) {
  let credentialStorePromise: Promise<SafeStorageCredentialStore> | null = null
  let authSyncPromise: Promise<void> | null = null
  let managerPromise: Promise<McpOAuthManager> | null = null
  let webSearchStorePromise: Promise<WebSearchStore> | null = null

  const getCredentialStore = () => {
    deps.assertOpen()
    return (credentialStorePromise ??= SafeStorageCredentialStore.open(
      deps.db,
      createElectronSafeStorageCipher(safeStorage)
    ))
  }

  const ensureAuthSynced = () =>
    deps.isClosed()
      ? Promise.resolve()
      : (authSyncPromise ??= getCredentialStore().then(async (credentialStore) => {
          const safeStorageAvailable =
            typeof safeStorage.isAsyncEncryptionAvailable === 'function'
              ? await safeStorage.isAsyncEncryptionAvailable()
              : safeStorage.isEncryptionAvailable()
          return runStartupAuthSync({
            agentDir: deps.getAgentDir(),
            sessionIndex: deps.sessionIndex,
            credentialStore,
            safeStorageAvailable,
            emitWarning: (msg) => deps.log('warn', `[auth-import] ${msg}`),
          })
        }))

  const getMcpOAuth = (): Promise<McpOAuthManager> => {
    deps.assertOpen()
    return (managerPromise ??= McpOAuthStore.open(
      deps.db,
      createElectronSafeStorageCipher(safeStorage)
    ).then((store) => new McpOAuthManager(store)))
  }

  const toMcpOAuthHooks = async (): Promise<DurableMcpOAuthHooks> => {
    const manager = await getMcpOAuth()
    return {
      createAuthProvider: (server) => manager.createAuthProvider(server),
      releaseAuthProvider: (provider) => manager.releaseAuthProvider(provider),
      onServerConnected: (url) => manager.onServerConnected(url),
      onAuthRequired: (url) => manager.onAuthRequired(url),
    }
  }

  const getWebSearchStore = (): Promise<WebSearchStore> => {
    deps.assertOpen()
    return (webSearchStorePromise ??= WebSearchStore.open(
      deps.db,
      createElectronSafeStorageCipher(safeStorage),
      {
        getPref: (key) => deps.sessionIndex.getPref(key) || null,
        setPref: (key, value) => deps.sessionIndex.setPref(key, value ?? ''),
      }
    ))
  }

  const close = async (): Promise<void> => {
    const manager = managerPromise ? await managerPromise.catch(() => null) : null
    managerPromise = null
    await manager?.close().catch(() => undefined)
    await Promise.allSettled([authSyncPromise, credentialStorePromise, webSearchStorePromise])
  }

  return {
    getCredentialStore,
    ensureAuthSynced,
    getMcpOAuth,
    getWebSearchStore,
    toMcpOAuthHooks,
    close,
  }
}
