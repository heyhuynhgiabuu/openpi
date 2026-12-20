import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CredentialCipher } from '../electron/services/credentials/credentialStore'
import { openUnifiedDatabase, type UnifiedDatabase } from '../electron/services/unifiedDb'
import {
  isAllowedSearxngIp,
  validateSearxngUrl,
  WebSearchStore,
} from '../electron/services/webSearchStore'

function makeFakeCipher(available = true) {
  let isAvail = available
  const encrypt = vi.fn(async (text: string) => {
    if (!isAvail) throw new Error('safeStorage unavailable')
    return Buffer.from(Buffer.from(text, 'utf8').toString('base64'), 'utf8')
  })
  const decrypt = vi.fn(async (buf: Buffer) => {
    if (!isAvail) throw new Error('safeStorage unavailable')
    return Buffer.from(buf.toString('utf8'), 'base64').toString('utf8')
  })
  const cipher: CredentialCipher = { isAvailable: async () => isAvail, encrypt, decrypt }
  return { cipher, encrypt, decrypt, setAvailable: (v: boolean) => (isAvail = v) }
}

function makeMemoryPrefs() {
  const prefs = new Map<string, string>()
  return {
    getPref: (k: string) => prefs.get(k) ?? null,
    setPref: (k: string, v: string | null) => {
      if (v === null) prefs.delete(k)
      else prefs.set(k, v)
    },
  }
}

describe('WebSearchStore & SearXNG validation', () => {
  let tmpDir: string
  let unifiedDb: UnifiedDatabase

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-web-search-store-'))
    unifiedDb = await openUnifiedDatabase(path.join(tmpDir, 'openpi.sqlite'))
  })

  afterEach(async () => {
    await unifiedDb.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('validates SearXNG IPs: allows public/loopback/LAN, blocks IMDS/0.0.0.0/link-local/zone', () => {
    expect(isAllowedSearxngIp('93.184.216.34')).toBe(true)
    expect(isAllowedSearxngIp('127.0.0.1')).toBe(true)
    expect(isAllowedSearxngIp('::1')).toBe(true)
    expect(isAllowedSearxngIp('10.0.0.5')).toBe(true)
    expect(isAllowedSearxngIp('172.16.0.1')).toBe(true)
    expect(isAllowedSearxngIp('192.168.1.20')).toBe(true)
    expect(isAllowedSearxngIp('fc00::1')).toBe(true)
    expect(isAllowedSearxngIp('::ffff:127.0.0.1')).toBe(true)

    expect(isAllowedSearxngIp('0.0.0.0')).toBe(false)
    expect(isAllowedSearxngIp('169.254.169.254')).toBe(false)
    expect(isAllowedSearxngIp('::ffff:169.254.169.254')).toBe(false)
    expect(isAllowedSearxngIp('fe80::1')).toBe(false)
    expect(isAllowedSearxngIp('224.0.0.1')).toBe(false)
    expect(isAllowedSearxngIp('ff02::1')).toBe(false)
    expect(isAllowedSearxngIp('fe80::1%en0')).toBe(false)

    expect(validateSearxngUrl('http://127.0.0.1:8080/')).toBe('http://127.0.0.1:8080')
    expect(validateSearxngUrl('http://localhost:8080/my%20search')).toBe(
      'http://localhost:8080/my%20search'
    )
    expect(() => validateSearxngUrl('http://localhost:0')).toThrow(/port/i)
    expect(() => validateSearxngUrl('http://169.254.169.254/')).toThrow(/not allowed/i)
    expect(() => validateSearxngUrl('http://0251.0376.0251.0376/')).toThrow(/not allowed/i)
    expect(() => validateSearxngUrl('http://user:pass@127.0.0.1:8080')).toThrow(/credentials/i)
    expect(() => validateSearxngUrl('ftp://127.0.0.1:8080')).toThrow(/http/i)
  })

  it('encrypts API keys in SQLite, avoids decrypting in getStatus, normalizes targets, and fails closed', async () => {
    const fake = makeFakeCipher(true)
    const store = await WebSearchStore.open(unifiedDb.db, fake.cipher, makeMemoryPrefs())

    await expect(store.saveConfig({ provider: 'brave', apiKey: 'bad\r\nkey' })).rejects.toThrow(
      /control characters|newlines/i
    )
    await expect(store.saveConfig({ provider: 'brave', apiKey: 'bad\0key' })).rejects.toThrow(
      /control characters|newlines/i
    )
    await expect(store.saveConfig({ provider: 'brave', apiKey: 'sk-test\u200b' })).rejects.toThrow(
      /printable ASCII/i
    )

    const saved = await store.saveConfig({ provider: 'brave', apiKey: 'brave-secret-123' })
    expect(saved.configured).toBe(true)
    expect(saved.hasApiKey).toBe(true)
    expect(store.getActiveProviderHost()).toBe('api.search.brave.com')
    expect(store.getActiveProviderTarget()).toEqual({
      provider: 'brave',
      host: 'api.search.brave.com',
      port: 443,
    })

    fake.decrypt.mockClear()
    const status = await store.getStatus()
    expect(status.configured).toBe(true)
    expect(fake.decrypt).not.toHaveBeenCalled()

    const resolved = await store.resolveActiveConfig()
    expect(resolved?.apiKey).toBe('brave-secret-123')
    expect(resolved?.port).toBe(443)

    await store.saveConfig({
      provider: 'searxng',
      searxngUrl: 'https://searx.example.com.:8443/search',
      apiKey: 'sx-key',
    })
    expect(store.getActiveProviderTarget()).toEqual({
      provider: 'searxng',
      host: 'searx.example.com',
      port: 8443,
    })

    fake.setAvailable(false)
    const degraded = await store.getStatus()
    expect(degraded.configured).toBe(false)
    expect(degraded.error).toMatch(/unavailable/i)
    await expect(store.resolveActiveConfig()).rejects.toThrow(/unavailable/i)

    fake.setAvailable(true)
    const cleared = await store.clear()
    expect(cleared.provider).toBe('none')
    expect(cleared.hasApiKey).toBe(false)
    expect(await store.resolveActiveConfig()).toBeNull()
  })

  it('serializes resolveActiveConfig with saveConfig so an old key is never paired with a new SearXNG URL', async () => {
    let releaseDecrypt: (() => void) | undefined
    const decryptStarted = new Promise<void>((resolve) => {
      releaseDecrypt = resolve
    })
    let allowDecryptFinish: (() => void) | undefined
    const decryptGate = new Promise<void>((resolve) => {
      allowDecryptFinish = resolve
    })
    const cipher: CredentialCipher = {
      isAvailable: async () => true,
      encrypt: async (text) => Buffer.from(text, 'utf8'),
      decrypt: async (buf) => {
        releaseDecrypt?.()
        await decryptGate
        return buf.toString('utf8')
      },
    }
    const store = await WebSearchStore.open(unifiedDb.db, cipher, makeMemoryPrefs())
    await store.saveConfig({
      provider: 'searxng',
      searxngUrl: 'http://127.0.0.1:8080',
      apiKey: 'old-key',
    })

    const resolvePromise = store.resolveActiveConfig()
    await decryptStarted
    const savePromise = store.saveConfig({
      provider: 'searxng',
      searxngUrl: 'http://127.0.0.1:9090',
      apiKey: 'new-key',
    })
    allowDecryptFinish?.()

    const [resolved] = await Promise.all([resolvePromise, savePromise])
    expect(resolved).toEqual({
      provider: 'searxng',
      host: '127.0.0.1',
      port: 8080,
      apiKey: 'old-key',
      searxngUrl: 'http://127.0.0.1:8080',
    })
    const after = await store.resolveActiveConfig()
    expect(after).toEqual({
      provider: 'searxng',
      host: '127.0.0.1',
      port: 9090,
      apiKey: 'new-key',
      searxngUrl: 'http://127.0.0.1:9090',
    })
  })
})
