import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { describe, expect, it } from 'vitest'
import type { CredentialCipher } from '../server/services/credentials/credentialStore'
import {
  createGondolinSecretStore,
  validateGondolinSecretHosts,
  validateGondolinSecretName,
} from '../server/services/gondolinSecretStore'
import { runMigrations } from '../server/session/sessionMigration'

function makeTestCipher(available = true): {
  cipher: CredentialCipher
  setAvailable(v: boolean): void
} {
  let isAvail = available
  const prefix = 'enc:'
  return {
    setAvailable(v: boolean) {
      isAvail = v
    },
    cipher: {
      isAvailable: async () => isAvail,
      encrypt: async (plain: string) => {
        if (!isAvail) throw new Error('cipher locked')
        return Buffer.from(`${prefix}${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8')
      },
      decrypt: async (blob: Buffer) => {
        if (!isAvail) throw new Error('cipher locked')
        const raw = blob.toString('utf8')
        if (!raw.startsWith(prefix)) throw new Error('bad ciphertext')
        return Buffer.from(raw.slice(prefix.length), 'base64').toString('utf8')
      },
    },
  }
}

describe('gondolinSecretStore', () => {
  it('encrypts secrets at rest, lists metadata only, resolves for VM, and fires onChange', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    const { cipher } = makeTestCipher(true)
    const store = createGondolinSecretStore(db, cipher)
    let changes = 0
    store.onChange(() => {
      changes += 1
    })

    try {
      const meta = await store.setSecret({
        name: 'GITHUB_TOKEN',
        hosts: ['API.GitHub.com', 'api.github.com'],
        value: 'ghp_super_secret_token_12345',
      })
      expect(meta.name).toBe('GITHUB_TOKEN')
      expect(meta.hosts).toEqual(['api.github.com'])
      expect('value' in meta).toBe(false)
      expect(changes).toBe(1)

      const listed = await store.listSecrets()
      expect(listed).toHaveLength(1)
      expect(listed[0]?.name).toBe('GITHUB_TOKEN')
      expect(listed[0]?.hosts).toEqual(['api.github.com'])
      expect(JSON.stringify(listed)).not.toContain('ghp_super_secret_token_12345')

      const resolved = await store.resolveSecretsForVm()
      expect(resolved).toEqual({
        GITHUB_TOKEN: {
          hosts: ['api.github.com'],
          value: 'ghp_super_secret_token_12345',
        },
      })

      expect(await store.deleteSecret('GITHUB_TOKEN')).toBe(true)
      expect(await store.deleteSecret('GITHUB_TOKEN')).toBe(false)
      expect(changes).toBe(2)
      expect(await store.listSecrets()).toEqual([])
      expect(await store.resolveSecretsForVm()).toEqual({})
    } finally {
      await db.close()
    }
  })

  it('fails closed when cipher is locked on setSecret or resolveSecretsForVm', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    const { cipher, setAvailable } = makeTestCipher(true)
    const store = createGondolinSecretStore(db, cipher)

    try {
      // Empty table resolves cleanly even when cipher is locked.
      setAvailable(false)
      expect(await store.resolveSecretsForVm()).toEqual({})
      await expect(
        store.setSecret({ name: 'NPM_TOKEN', hosts: ['registry.npmjs.org'], value: 'secret' })
      ).rejects.toThrow(/master key encryption is unavailable/i)

      // Once a secret is stored, locking the cipher MUST fail closed on VM boot.
      setAvailable(true)
      await store.setSecret({
        name: 'NPM_TOKEN',
        hosts: ['registry.npmjs.org'],
        value: 'npm_secret',
      })
      setAvailable(false)
      await expect(store.resolveSecretsForVm()).rejects.toThrow(
        /master key encryption is unavailable/i
      )
    } finally {
      await db.close()
    }
  })

  it('rejects reserved/dangerous env var names and wildcard or IP hosts', () => {
    for (const bad of [
      'PATH',
      'path',
      'LD_PRELOAD',
      'DYLD_INSERT_LIBRARIES',
      'NODE_OPTIONS',
      'HTTP_PROXY',
      'https_proxy',
      'COCA_MASTER_KEY',
      'OPENPI_MASTER_KEY',
      'GONDOLIN_SECRET',
      'HOME',
      'GIT_SSH_COMMAND',
      '123INVALID',
      'BAD-NAME',
    ]) {
      expect(() => validateGondolinSecretName(bad), bad).toThrow()
    }
    expect(validateGondolinSecretName('MY_API_TOKEN_2')).toBe('MY_API_TOKEN_2')

    for (const badHost of ['*', '*.github.com', '127.0.0.1', '169.254.169.254', 'localhost']) {
      expect(() => validateGondolinSecretHosts([badHost]), badHost).toThrow()
    }
    expect(validateGondolinSecretHosts(['api.github.com', 'uploads.github.com'])).toEqual([
      'api.github.com',
      'uploads.github.com',
    ])
  })
})
