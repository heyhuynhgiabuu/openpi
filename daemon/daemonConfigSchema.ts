import path from 'node:path'
import { z } from 'zod'
import { DEFAULT_DAEMON_PORT, normalizeAllowedOrigins } from './bind'
import { normalizeCfAccessTeam } from './cfAccess'
import { hasControlChars } from './cliFlags'
import { parsePreviewHostSlug } from './devPreviewHeaders'

const HEX_64_RE = /^[0-9a-fA-F]{64}$/
const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/

function isValidPreviewBaseDomain(value: string): boolean {
  if (value.length === 0 || value.length > 220) return false
  if (value.includes('://') || value.includes(':') || value.includes('/') || value.includes('*')) {
    return false
  }
  if (value.startsWith('.') || value.endsWith('.') || IPV4_RE.test(value)) return false
  if (value === 'localhost') return true
  const labels = value.split('.')
  return labels.length >= 2 && labels.every((label) => DNS_LABEL_RE.test(label))
}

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
    localPort: z.number().int().min(0).max(65535).optional(),
    localSocketPath: nonEmptyCleanString
      .refine((v) => path.isAbsolute(v), {
        message: 'localSocketPath must be an absolute path',
      })
      .optional(),
    localAttachToken: z.boolean().optional(),
    ui: z.enum(['renderer']).optional(),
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
    previewPort: z.number().int().min(0).max(65535).optional(),
    previewBaseDomain: nonEmptyCleanString
      .transform((v) => v.toLowerCase())
      .refine(isValidPreviewBaseDomain, {
        message:
          'previewBaseDomain must be a lowercase DNS domain (e.g. example.com or localhost) without scheme, port, or wildcard',
      })
      .optional(),
    previewCfAccessAud: nonEmptyCleanString
      .refine((v) => !/\s/.test(v), { message: 'previewCfAccessAud must not contain whitespace' })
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
    const effectivePort = cfg.port ?? DEFAULT_DAEMON_PORT
    if (
      !cfg.socketPath &&
      cfg.localPort !== undefined &&
      cfg.localPort > 0 &&
      cfg.localPort === effectivePort
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['localPort'],
        message: `localPort (${cfg.localPort}) must not equal primary port (${effectivePort})`,
      })
    }
    if (cfg.socketPath && cfg.localSocketPath && cfg.socketPath === cfg.localSocketPath) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['localSocketPath'],
        message: 'localSocketPath must not equal primary socketPath',
      })
    }
    if (Boolean(cfg.cfAccessTeam) !== Boolean(cfg.cfAccessAud)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [cfg.cfAccessTeam ? 'cfAccessAud' : 'cfAccessTeam'],
        message: 'cfAccessTeam and cfAccessAud must both be set together',
      })
    }
    const hasPreviewPort = cfg.previewPort !== undefined
    const hasPreviewDomain = cfg.previewBaseDomain !== undefined
    if (hasPreviewPort !== hasPreviewDomain) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [hasPreviewPort ? 'previewBaseDomain' : 'previewPort'],
        message: 'previewPort and previewBaseDomain must both be set together',
      })
    }
    if (cfg.previewCfAccessAud && (!cfg.cfAccessTeam || !cfg.previewBaseDomain)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['previewCfAccessAud'],
        message: 'previewCfAccessAud requires both cfAccessTeam and previewBaseDomain',
      })
    }
    if (cfg.previewBaseDomain && cfg.previewBaseDomain !== 'localhost') {
      if (!cfg.cfAccessTeam || !cfg.previewCfAccessAud) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [!cfg.cfAccessTeam ? 'cfAccessTeam' : 'previewCfAccessAud'],
          message: 'Remote previewBaseDomain requires both cfAccessTeam and previewCfAccessAud',
        })
      }
      if (cfg.previewCfAccessAud && cfg.cfAccessAud && cfg.previewCfAccessAud === cfg.cfAccessAud) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['previewCfAccessAud'],
          message: 'previewCfAccessAud must be distinct from cfAccessAud',
        })
      }
    }
    if (cfg.previewBaseDomain && cfg.allowedOrigins) {
      const base = cfg.previewBaseDomain
      const collides = cfg.allowedOrigins.some((origin) => {
        try {
          const host = new URL(origin).hostname.toLowerCase()
          return host === base || parsePreviewHostSlug(host, base) !== null
        } catch {
          return false
        }
      })
      if (collides) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['previewBaseDomain'],
          message: 'previewBaseDomain must not collide with an allowedOrigins hostname',
        })
      }
    }
    if (cfg.previewPort !== undefined && cfg.previewPort > 0) {
      if (!cfg.socketPath && cfg.previewPort === effectivePort) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['previewPort'],
          message: `previewPort (${cfg.previewPort}) must not equal primary port (${effectivePort})`,
        })
      }
      if (cfg.localPort !== undefined && cfg.localPort > 0 && cfg.previewPort === cfg.localPort) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['previewPort'],
          message: `previewPort (${cfg.previewPort}) must not equal localPort (${cfg.localPort})`,
        })
      }
    }
  })

export type DaemonConfig = z.infer<typeof daemonConfigSchema>
