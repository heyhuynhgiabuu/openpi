import { z } from 'zod'

export const appInfoSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  releaseChannel: z.string().min(1).nullable(),
})
export type AppInfo = z.infer<typeof appInfoSchema>

// ─── Preferences ────────────────────────────────────────────────────────────

export const getPrefSchema = z.object({ key: z.string().min(1).max(100) })
export type GetPref = z.infer<typeof getPrefSchema>

export const setPrefSchema = z.object({
  key: z.string().min(1).max(100),
  value: z.string().max(10_000),
})
export type SetPref = z.infer<typeof setPrefSchema>

// ─── Remote surface (Settings → Remote; the PWA is the phone-side client) ───

export const remoteDeviceRoleSchema = z.enum(['owner', 'operator', 'viewer'])
export type RemoteDeviceRole = z.infer<typeof remoteDeviceRoleSchema>

export const remoteDeviceSchema = z.object({
  id: z.number(),
  name: z.string(),
  role: remoteDeviceRoleSchema.optional(),
  createdAt: z.string(),
  lastSeenAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  expiresAt: z.string().nullable().optional(),
})
export type RemoteDevice = z.infer<typeof remoteDeviceSchema>

export const viewerInviteResultSchema = z.object({
  inviteToken: z.string().min(1),
  inviteExpiresAt: z.number().int().positive(),
  deviceTtlMinutes: z.number().int().positive(),
  name: z.string().min(1),
})
export type ViewerInviteResult = z.infer<typeof viewerInviteResultSchema>

export const remoteStatusSchema = z.object({
  enabled: z.boolean(),
  port: z.number().nullable(),
  controlEnabled: z.boolean(),
  devices: z.array(remoteDeviceSchema),
  currentDeviceId: z.number().int().positive().nullable().optional(),
  protectedDeviceId: z.number().int().positive().nullable().optional(),
})
export type RemoteStatus = z.infer<typeof remoteStatusSchema>

export const remoteSetEnabledRequestSchema = z.object({ enabled: z.boolean() }).strict()
export type RemoteSetEnabledRequest = z.infer<typeof remoteSetEnabledRequestSchema>

export interface OpenPiRemoteAPI {
  remoteStatus(): Promise<RemoteStatus>
  remoteSetEnabled(enabled: boolean): Promise<RemoteStatus>
  remoteSetControlEnabled(enabled: boolean): Promise<RemoteStatus>
  remoteBeginPairing(): Promise<{ code: string; expiresAt: number }>
  remoteCancelPairing(): Promise<void>
  remoteRevokeDevice(id: number): Promise<void>
  remoteSetDeviceRole?(id: number, role: RemoteDeviceRole): Promise<void>
  remoteCreateViewerInvite?(input?: {
    name?: string
    deviceTtlMinutes?: number
  }): Promise<ViewerInviteResult>
}

export const remotePairStartSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
  expiresAt: z.number(),
})
export type RemotePairStart = z.infer<typeof remotePairStartSchema>

export const remoteRevokeRequestSchema = z.object({ id: z.number().int().positive() }).strict()
export type RemoteRevokeRequest = z.infer<typeof remoteRevokeRequestSchema>

export const playSoundEffectSchema = z.object({
  sound: z.string().min(1).max(50),
})
export type PlaySoundEffectRequest = z.infer<typeof playSoundEffectSchema>

// ─── Pi & App self-update ───────────────────────────────────────────────────

export const piUpdateCheckResultSchema = z.object({
  currentVersion: z.string(),
  latestVersion: z.string().nullable(),
  packageName: z.string().nullable(),
  updateAvailable: z.boolean(),
  checkedAt: z.string(),
  error: z.string().nullable(),
})
export type PiUpdateCheckResult = z.infer<typeof piUpdateCheckResultSchema>

export const piUpdateInstallResultSchema = z.object({
  ok: z.boolean(),
  output: z.string(),
  /**
   * True when the install updated a file under node_modules and a full app
   * restart is required for the new Pi version to take effect.
   */
  requiresRestart: z.boolean().default(false),
  /** Translated, user-facing message — useful when `ok: false`. */
  message: z.string().optional(),
})
export type PiUpdateInstallResult = z.infer<typeof piUpdateInstallResultSchema>

export const appUpdateStatusSchema = z.object({
  state: z.enum(['idle', 'checking', 'available', 'up-to-date', 'error']),
  currentVersion: z.string(),
  latestVersion: z.string().nullable(),
  releaseUrl: z.string().nullable(),
  checkedAt: z.string().nullable(),
  error: z.string().nullable(),
})
export type AppUpdateStatus = z.infer<typeof appUpdateStatusSchema>
