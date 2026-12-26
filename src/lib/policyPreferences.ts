import { z } from 'zod'

/**
 * Coca policy preferences: optional rails around what the agent may do.
 *
 * These are host-owned (they configure Coca's own extension/host behaviour),
 * unlike the Pi settings in `settingsHost`, which Pi reads.
 */

export const SANDBOX_NETWORK_EGRESS_PREF_KEY = 'policy.sandbox_network_egress'
export const SANDBOX_STRICT_HOME_READS_PREF_KEY = 'policy.sandbox_strict_home_reads'

export const policyPreferenceKeySchema = z.enum([
  'preApplyReview',
  'sandboxNetworkEgress',
  'sandboxStrictHomeReads',
])

export type PolicyPreferenceKey = z.infer<typeof policyPreferenceKeySchema>

export const policyPreferencesSchema = z
  .object({
    preApplyReview: z.boolean(),
    sandboxNetworkEgress: z.boolean(),
    sandboxStrictHomeReads: z.boolean(),
  })
  .strict()

export type PolicyPreferences = z.infer<typeof policyPreferencesSchema>

export interface PolicyPreferenceMeta {
  key: PolicyPreferenceKey
  storageKey: string
  label: string
  description: string
  defaultValue: boolean
}

export const POLICY_PREFERENCES: PolicyPreferenceMeta[] = [
  {
    key: 'preApplyReview',
    storageKey: 'policy.pre_apply_review',
    label: 'Review file edits before they apply',
    description:
      'Pi asks before it writes a file; inside Coca an edit opens a hunk review where you choose which parts to keep.',
    defaultValue: false,
  },
  {
    key: 'sandboxNetworkEgress',
    storageKey: SANDBOX_NETWORK_EGRESS_PREF_KEY,
    label: 'Sandbox agent network egress (macOS)',
    description:
      'Route local agent shell traffic through a loopback HTTP/CONNECT proxy allowing only curated dev registries and your Network egress rules (applies in all modes including YOLO; blocks SSH git remotes and local dev servers).',
    defaultValue: false,
  },
  {
    key: 'sandboxStrictHomeReads',
    storageKey: SANDBOX_STRICT_HOME_READS_PREF_KEY,
    label: 'Restrict agent reads from personal folders (macOS)',
    description:
      'Enabled by default on macOS. Deny sandboxed shell reads of Documents, Desktop, Downloads, Movies, Pictures, Music, iCloud Drive (Mobile Documents), Keychains, Mail, Messages, Safari, Cookies, Group Containers, browser profiles, and sensitive ~/.config subdirs while preserving workspace, git, temp, and dev toolchains (~/.config/git, ~/.nvm, ~/.cargo, ~/.rustup, ~/.pyenv, ~/.local). Keychain/OAuth CLIs (e.g. gh, gcloud, op) stay outside agent bash and run via host terminal or host actions.',
    defaultValue: true,
  },
]

/** Kept in step with POLICY_PREFERENCES by policyPreferences.test.ts. */
export const DEFAULT_POLICY_PREFERENCES: PolicyPreferences = {
  preApplyReview: false,
  sandboxNetworkEgress: false,
  sandboxStrictHomeReads: true,
}

function parsePref(raw: string | null, meta: PolicyPreferenceMeta): boolean {
  return raw == null || raw === '' ? meta.defaultValue : raw === 'true'
}

/** Renderer-side read; uses typed daemon RPC when present, falling back to `getPref`. */
export async function loadPolicyPreferences(): Promise<PolicyPreferences> {
  if (typeof window.openpi.getPolicyPreferences === 'function') {
    return window.openpi.getPolicyPreferences()
  }
  const entries = await Promise.all(
    POLICY_PREFERENCES.map(async (pref) => {
      const raw = await window.openpi.getPref(pref.storageKey)
      return [pref.key, parsePref(raw, pref)] as const
    })
  )

  return entries.reduce(
    (acc, [key, value]) => {
      acc[key] = value
      return acc
    },
    { ...DEFAULT_POLICY_PREFERENCES }
  )
}

/**
 * Main-process read for callers that need the values before the renderer exists,
 * such as the environment the Pi sidecar is spawned with.
 */
export function readPolicyPreferences(getPref: (key: string) => string | null): PolicyPreferences {
  const entries = POLICY_PREFERENCES.map(
    (pref) => [pref.key, parsePref(getPref(pref.storageKey), pref)] as const
  )

  return entries.reduce(
    (acc, [key, value]) => {
      acc[key] = value
      return acc
    },
    { ...DEFAULT_POLICY_PREFERENCES }
  )
}
