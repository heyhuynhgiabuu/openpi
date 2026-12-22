import { cleanup, render } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isGitMetadataPath } from '../electron/ipc/fileGuards'
import { ChangelogModal } from '../src/components/ChangelogModal'

describe('security hardening guards', () => {
  const originalOpenpi = window.openpi

  afterEach(() => {
    cleanup()
    window.openpi = originalOpenpi
  })

  it('matches .git metadata case-insensitively in isGitMetadataPath', () => {
    expect(isGitMetadataPath('.git/config')).toBe(true)
    expect(isGitMetadataPath('.GIT/hooks/pre-commit')).toBe(true)
    expect(isGitMetadataPath('.gitignore')).toBe(false)
  })

  it('sanitizes ChangelogModal HTML with DOMPurify', async () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    window.openpi = {
      getChangelog: vi.fn(
        async () =>
          '# v0.8.0\n\n<script>window.__xss=1</script><img src=x onerror="window.__xss=2">Safe text'
      ),
    } as never

    render(() => <ChangelogModal open onClose={vi.fn()} />)
    await vi.waitFor(() => {
      const content = document.querySelector('.changelog-content')
      expect(content?.textContent).toContain('Safe text')
      expect(content?.querySelector('script')).toBeNull()
      expect(content?.innerHTML).not.toContain('onerror')
    })
  })
})
