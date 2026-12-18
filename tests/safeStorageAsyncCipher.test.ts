import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { describe, expect, it } from 'vitest'
import {
  createElectronSafeStorageCipher,
  SafeStorageCredentialStore,
} from '../electron/services/credentials/credentialStore'

describe('createElectronSafeStorageCipher (Electron 45 async API)', () => {
  it('prefers async safeStorage methods and fails closed when async availability is false', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    try {
      let available = true
      const asyncCipher = createElectronSafeStorageCipher({
        isEncryptionAvailable: () => {
          throw new Error('sync isEncryptionAvailable should not be called')
        },
        encryptString: () => {
          throw new Error('sync encryptString should not be called')
        },
        decryptString: () => {
          throw new Error('sync decryptString should not be called')
        },
        isAsyncEncryptionAvailable: async () => available,
        encryptStringAsync: async (plainText: string) => Buffer.from(`async:${plainText}`, 'utf8'),
        decryptStringAsync: async (encrypted: Buffer) => ({
          result: encrypted.toString('utf8').replace(/^async:/, ''),
          shouldReEncrypt: true,
        }),
      })

      const store = await SafeStorageCredentialStore.open(db, asyncCipher)
      await store.modify('anthropic', async () => ({ type: 'api_key', key: 'sk-async-45' }))
      expect(await store.read('anthropic')).toEqual({ type: 'api_key', key: 'sk-async-45' })

      available = false
      await expect(store.read('anthropic')).rejects.toThrow(/unavailable/)
      await expect(
        store.modify('openai', async () => ({ type: 'api_key', key: 'sk-blocked' }))
      ).rejects.toThrow(/unavailable/)
    } finally {
      await db.close()
    }
  })
})
