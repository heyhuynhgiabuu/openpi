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

function readTokenMap(filePath: string, platform: NodeJS.Platform): Record<string, string> {
  let linkStat: fs.BigIntStats
  try {
    linkStat = fs.lstatSync(filePath, { bigint: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw err
  }
  if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
    throw new Error(`Attach token store must be a regular file: ${filePath}`)
  }
  const flags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
  const fd = fs.openSync(filePath, flags)
  try {
    const stat = fs.fstatSync(fd, { bigint: true })
    if (!stat.isFile() || stat.dev !== linkStat.dev || stat.ino !== linkStat.ino) {
      throw new Error(`Attach token store changed or is not a regular file: ${filePath}`)
    }
    if (platform !== 'win32' && (stat.mode & 0o077n) !== 0n) {
      throw new Error('Attach token store must not be group or world accessible (chmod 600)')
    }
    const raw = fs.readFileSync(fd, 'utf8')
    const parsed = tokenMapSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) {
      throw new Error(`Attach token store is malformed: ${filePath}`)
    }
    return { ...parsed.data }
  } finally {
    fs.closeSync(fd)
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
        if (memoryToken !== null) return memoryToken
        if (localCleared) return null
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

  const platform = options.platform ?? process.platform
  let opQueue: Promise<void> = Promise.resolve()
  const runSerialized = <T>(work: () => Promise<T>): Promise<T> => {
    const next = opQueue.then(work, work)
    opQueue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  return {
    loadToken(): Promise<string | null> {
      return runSerialized(async () => {
        if (memoryToken !== null) return memoryToken
        let encoded: string | undefined
        try {
          encoded = readTokenMap(filePath, platform)[options.targetKey]
        } catch {
          return null
        }
        if (!encoded) return null
        if (!(await options.cipher.isAvailable())) return null
        try {
          return await options.cipher.decrypt(Buffer.from(encoded, 'base64'))
        } catch {
          return null
        }
      })
    },
    saveToken(token: string): Promise<void> {
      return runSerialized(async () => {
        if (!(await options.cipher.isAvailable())) {
          memoryToken = token
          return
        }
        const encrypted = await options.cipher.encrypt(token)
        const map = readTokenMap(filePath, platform)
        map[options.targetKey] = encrypted.toString('base64')
        writeFileAtomic(filePath, `${JSON.stringify(map, null, 2)}\n`)
        memoryToken = token
      })
    },
    clearToken(): Promise<void> {
      return runSerialized(async () => {
        memoryToken = null
        const map = readTokenMap(filePath, platform)
        if (!(options.targetKey in map)) return
        delete map[options.targetKey]
        writeFileAtomic(filePath, `${JSON.stringify(map, null, 2)}\n`)
      })
    },
  }
}
