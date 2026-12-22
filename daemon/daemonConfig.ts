import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { normalizeAllowedOrigins } from './bind'
import { normalizeCfAccessTeam } from './cfAccess'
import { hasControlChars } from './cliFlags'
import { errorCodeOf, writeFileAtomicPrivate } from './lockGuard'

export const DAEMON_CONFIG_FILENAME = 'daemon.json'
const MAX_CONFIG_FILE_BYTES = 32 * 1024
const HEX_64_RE = /^[0-9a-fA-F]{64}$/

const nonEmptyCleanString = z
  .string()
  .trim()
  .min(1)
  .refine((v) => !hasControlChars(v), { message: 'Value must not contain control characters' })

const keyFilePathSchema = nonEmptyCleanString
  .refine((v) => !HEX_64_RE.test(v), {
    message: 'keyFile must be a file path, never raw master key material',
  })
  .refine((v) => path.isAbsolute(v), {
    message: 'keyFile must be an absolute path',
  })

export const daemonConfigSchema = z
  .object({
    host: nonEmptyCleanString.optional(),
    port: z.number().int().min(0).max(65535).optional(),
    socketPath: nonEmptyCleanString.optional(),
    localAttachToken: z.boolean().optional(),
    ui: z.enum(['renderer', 'pwa']).optional(),
    shellDir: nonEmptyCleanString.optional(),
    webDir: nonEmptyCleanString.optional(),
    noShell: z.boolean().optional(),
    allowNonLoopback: z.boolean().optional(),
    trustProxy: z.boolean().optional(),
    allowedOrigins: z
      .array(z.string())
      .transform((origins, ctx) => {
        try {
          return [...normalizeAllowedOrigins(origins)]
        } catch (err) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: err instanceof Error ? err.message : String(err),
          })
          return z.NEVER
        }
      })
      .optional(),
    controlEnabled: z.boolean().optional(),
    keyFile: keyFilePathSchema.optional(),
    cfAccessTeam: nonEmptyCleanString
      .transform((value, ctx) => {
        try {
          return normalizeCfAccessTeam(value)
        } catch (err) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: err instanceof Error ? err.message : String(err),
          })
          return z.NEVER
        }
      })
      .optional(),
    cfAccessAud: nonEmptyCleanString
      .refine((v) => !/\s/.test(v), { message: 'cfAccessAud must not contain whitespace' })
      .optional(),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    if (cfg.localAttachToken === true && !cfg.socketPath) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['localAttachToken'],
        message: 'localAttachToken requires socketPath',
      })
    }
    if (cfg.socketPath && cfg.host) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['host'],
        message: 'Cannot combine socketPath with host',
      })
    }
    if (Boolean(cfg.cfAccessTeam) !== Boolean(cfg.cfAccessAud)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [cfg.cfAccessTeam ? 'cfAccessAud' : 'cfAccessTeam'],
        message: 'cfAccessTeam and cfAccessAud must both be set together',
      })
    }
  })

export type DaemonConfig = z.infer<typeof daemonConfigSchema>
export {
  applyDaemonConfigSet,
  DAEMON_CONFIG_KEYS,
  isDaemonConfigKey,
  type DaemonConfigKey,
} from './daemonConfigSet'

export interface DaemonConfigIoOptions {
  readonly platform?: NodeJS.Platform
  readonly uid?: number
}

export function daemonConfigPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), DAEMON_CONFIG_FILENAME)
}

/**
 * Reads `<dataDir>/daemon.json` without following symlinks and enforces owner UID
 * and `0600` permissions on POSIX. Returns `null` when absent.
 */
export function readDaemonConfig(
  dataDir: string,
  options?: DaemonConfigIoOptions
): DaemonConfig | null {
  const platform = options?.platform ?? process.platform
  const filePath = daemonConfigPath(dataDir)
  let linkStat: fs.BigIntStats
  try {
    linkStat = fs.lstatSync(filePath, { bigint: true })
  } catch (err) {
    if (errorCodeOf(err) === 'ENOENT') return null
    throw err
  }
  if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
    throw new Error(`Daemon config must be a regular file (symlinks rejected): ${filePath}`)
  }
  const flags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
  const fd = fs.openSync(filePath, flags)
  let rawText: string
  try {
    const stat = fs.fstatSync(fd, { bigint: true })
    if (!stat.isFile()) {
      throw new Error(`Daemon config must be a regular file: ${filePath}`)
    }
    if (stat.dev !== linkStat.dev || stat.ino !== linkStat.ino) {
      throw new Error(`Daemon config changed while opening: ${filePath}`)
    }
    if (platform !== 'win32') {
      const expectedUid = options?.uid ?? process.getuid?.()
      if (expectedUid !== undefined && Number(stat.uid) !== expectedUid) {
        throw new Error(`Daemon config must be owned by the current user: ${filePath}`)
      }
      if ((stat.mode & 0o077n) !== 0n) {
        throw new Error(
          `Daemon config must not be group or world accessible (chmod 600): ${filePath}`
        )
      }
    }
    if (stat.size > BigInt(MAX_CONFIG_FILE_BYTES)) {
      throw new Error(`Daemon config exceeds ${MAX_CONFIG_FILE_BYTES} bytes: ${filePath}`)
    }
    const size = Number(stat.size)
    const buf = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      const read = fs.readSync(fd, buf, offset, size - offset, offset)
      if (read === 0) break
      offset += read
    }
    rawText = buf.subarray(0, offset).toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawText)
  } catch (err) {
    throw new Error(
      `Invalid JSON in ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    )
  }
  const parsed = daemonConfigSchema.safeParse(parsedJson)
  if (!parsed.success) {
    const summary = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'config'}: ${issue.message}`)
      .join('; ')
    throw new Error(`Invalid daemon config in ${filePath}: ${summary}`)
  }
  return parsed.data
}

/** Validates and atomically writes `<dataDir>/daemon.json` with mode `0600`. */
export function writeDaemonConfig(
  dataDir: string,
  config: DaemonConfig,
  options?: DaemonConfigIoOptions
): string {
  const platform = options?.platform ?? process.platform
  const validated = daemonConfigSchema.parse(config)
  const dir = path.resolve(dataDir)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const targetPath = daemonConfigPath(dir)
  try {
    const existing = fs.lstatSync(targetPath)
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error(`Refusing to overwrite non-regular daemon config at ${targetPath}`)
    }
  } catch (err) {
    if (errorCodeOf(err) !== 'ENOENT') throw err
  }
  const payload = Buffer.from(`${JSON.stringify(validated, null, 2)}\n`, 'utf8')
  writeFileAtomicPrivate(targetPath, payload)
  if (platform !== 'win32') fs.chmodSync(targetPath, 0o600)
  return targetPath
}
