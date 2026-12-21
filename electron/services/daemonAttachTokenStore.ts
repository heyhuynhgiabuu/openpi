import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { readLocalAttachTokenFile } from '../../daemon/localAttach'
import type { CredentialCipher } from './credentials/credentialStore'

const tokenMapSchema = z.record(z.string(), z.string().min(1))
const ATTACH_TOKENS_FILE = 'attach-tokens.json'

function writeFileAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  const fd = fs.openSync(tmpPath, 'wx', 0o600)
  let closed = false
  try {
    fs.writeFileSync(fd, content, 'utf8')
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    closed = true
    fs.renameSync(tmpPath, filePath)
  } catch (err) {
    if (!closed) {
      try {
        fs.closeSync(fd)
      } catch {
        // Ignore close failure.
      }
    }
    try {
      fs.unlinkSync(tmpPath)
    } catch {
      // Best-effort cleanup.
    }
    throw err
  }
}

function readTokenMap(filePath: string): Record<string, string> {
  try {
    const stat = fs.lstatSync(filePath)
    if (stat.isSymbolicLink() || !stat.isFile()) return {}
    const parsed = tokenMapSchema.safeParse(JSON.parse(fs.readFileSync(filePath, 'utf8')))
    return parsed.success ? { ...parsed.data } : {}
  } catch {
    return {}
  }
}

export interface AttachTokenController {
  loadToken(): Promise<string | null>
  saveToken(token: string): Promise<void>
  clearToken(): Promise<void>
}

/**
 * Manages device tokens for Electron thin-shell attach mode:
 * - For HTTP(S) targets: encrypts tokens with `safeStorage` in `<userData>/attach-tokens.json`
 *   (fail-closed in-memory only when `safeStorage` is unavailable; never writes plaintext).
 * - For Unix-socket targets: reads `<tokenPath>` (0600, O_NOFOLLOW) and never overwrites or
 *   deletes the daemon's token file on save/clear.
 */
export function createAttachTokenController(options: {
  readonly targetKey: string
  readonly userDataDir: string
  readonly cipher: CredentialCipher
  readonly localTokenPath?: string
  readonly platform?: NodeJS.Platform
}): AttachTokenController {
  const filePath = path.join(options.userDataDir, ATTACH_TOKENS_FILE)
  let memoryToken: string | null = null
  let localCleared = false

  if (options.localTokenPath) {
    const tokenPath = options.localTokenPath
    return {
      async loadToken(): Promise<string | null> {
        if (localCleared) return memoryToken
        try {
          return readLocalAttachTokenFile(tokenPath, options.platform)
        } catch {
          return null
        }
      },
      async saveToken(token: string): Promise<void> {
        memoryToken = token
        localCleared = false
      },
      async clearToken(): Promise<void> {
        memoryToken = null
        localCleared = true
      },
    }
  }

  return {
    async loadToken(): Promise<string | null> {
      if (memoryToken !== null) return memoryToken
      const encoded = readTokenMap(filePath)[options.targetKey]
      if (!encoded) return null
      if (!(await options.cipher.isAvailable())) return null
      try {
        return await options.cipher.decrypt(Buffer.from(encoded, 'base64'))
      } catch {
        return null
      }
    },
    async saveToken(token: string): Promise<void> {
      memoryToken = token
      if (!(await options.cipher.isAvailable())) return
      const encrypted = await options.cipher.encrypt(token)
      const map = readTokenMap(filePath)
      map[options.targetKey] = encrypted.toString('base64')
      writeFileAtomic(filePath, `${JSON.stringify(map, null, 2)}\n`)
    },
    async clearToken(): Promise<void> {
      memoryToken = null
      const map = readTokenMap(filePath)
      if (!(options.targetKey in map)) return
      delete map[options.targetKey]
      writeFileAtomic(filePath, `${JSON.stringify(map, null, 2)}\n`)
    },
  }
}
