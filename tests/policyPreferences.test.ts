import { describe, expect, it } from 'vitest'
import {
  DEFAULT_POLICY_PREFERENCES,
  POLICY_PREFERENCES,
  readPolicyPreferences,
} from '../src/lib/policyPreferences'

function prefs(entries: Record<string, string> = {}) {
  return (key: string) => entries[key] ?? null
}

describe('policy preferences', () => {
  it('keeps the default record in step with the preference metadata', () => {
    for (const meta of POLICY_PREFERENCES) {
      expect(DEFAULT_POLICY_PREFERENCES[meta.key]).toBe(meta.defaultValue)
    }
    expect(Object.keys(DEFAULT_POLICY_PREFERENCES)).toHaveLength(POLICY_PREFERENCES.length)
  })

  it('falls back to the default when nothing is stored', () => {
    expect(readPolicyPreferences(prefs())).toEqual({
      preApplyReview: false,
      sandboxNetworkEgress: false,
      sandboxStrictHomeReads: false,
    })
  })

  it('reads the stored value', () => {
    expect(
      readPolicyPreferences(
        prefs({
          'policy.pre_apply_review': 'true',
          'policy.sandbox_network_egress': 'true',
          'policy.sandbox_strict_home_reads': 'true',
        })
      )
    ).toEqual({
      preApplyReview: true,
      sandboxNetworkEgress: true,
      sandboxStrictHomeReads: true,
    })
    expect(
      readPolicyPreferences(
        prefs({
          'policy.pre_apply_review': 'false',
          'policy.sandbox_network_egress': 'false',
          'policy.sandbox_strict_home_reads': 'false',
        })
      )
    ).toEqual({
      preApplyReview: false,
      sandboxNetworkEgress: false,
      sandboxStrictHomeReads: false,
    })
  })
})
