import path from 'node:path'
import { z } from 'zod'
import { normalizeAllowedOrigins } from './bind'
import { normalizeCfAccessTeam } from './cfAccess'
import { hasControlChars } from './cliFlags'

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
