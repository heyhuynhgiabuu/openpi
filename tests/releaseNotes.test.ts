import { describe, expect, it } from 'vitest'
import { updateChangelogText } from '../scripts/release.mjs'

describe('release changelog promotion', () => {
  it('moves the Unreleased body under the new version exactly once', () => {
    const current = `# Changelog

## [Unreleased]

### Added

- Intel builds

### Fixed

- Provider login

## [0.2.4] - 2026-06-30

- Previous release
`

    const result = updateChangelogText(
      current,
      '0.2.5',
      '2026-07-26',
      'OpenPi 0.2.5 updates Pi integration and macOS compatibility.'
    )

    expect(result).toContain(
      '## [Unreleased]\n\n## [0.2.5] - 2026-07-26\n\nOpenPi 0.2.5 updates Pi integration and macOS compatibility.\n\n### Added'
    )
    expect(result.match(/Intel builds/g)).toHaveLength(1)
    expect(result.match(/Provider login/g)).toHaveLength(1)
    expect(result.indexOf('## [0.2.5]')).toBeLessThan(result.indexOf('## [0.2.4]'))
  })

  it('does not duplicate release notes when the supplied notes match Unreleased', () => {
    const notes = '### Fixed\n\n- Provider login'
    const result = updateChangelogText(
      `# Changelog\n\n## [Unreleased]\n\n${notes}\n\n## [0.2.4] - 2026-06-30\n`,
      '0.2.5',
      '2026-07-26',
      notes
    )

    expect(result.match(/Provider login/g)).toHaveLength(1)
  })

  it('creates the new version when no Unreleased heading exists', () => {
    const result = updateChangelogText(
      '# Changelog\n\n## [0.2.4] - 2026-06-30\n',
      '0.2.5',
      '2026-07-26',
      '- Fixes and improvements'
    )

    expect(result).toContain('## [0.2.5] - 2026-07-26\n\n- Fixes and improvements')
  })

  it('puts the new version above older ones when no Unreleased heading exists', () => {
    const result = updateChangelogText(
      '# Changelog\n\n## [0.2.4] - 2026-06-30\n\n- Four\n\n## [0.2.3] - 2026-06-01\n\n- Three\n',
      '0.2.5',
      '2026-07-26',
      '- Five'
    )

    expect(result).toBe(
      '# Changelog\n\n## [0.2.5] - 2026-07-26\n\n- Five\n\n## [0.2.4] - 2026-06-30\n\n- Four\n\n## [0.2.3] - 2026-06-01\n\n- Three\n'
    )
  })

  it('appends after the title when the changelog has no versions yet', () => {
    expect(updateChangelogText('# Changelog\n', '0.1.0', '2026-01-01', '- First')).toBe(
      '# Changelog\n\n## [0.1.0] - 2026-01-01\n\n- First\n'
    )
  })
})
