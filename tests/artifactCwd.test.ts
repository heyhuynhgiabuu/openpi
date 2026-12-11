import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({}))
vi.mock('../electron/services/notificationHost', () => ({ emitSessionError: vi.fn() }))
vi.mock('../electron/git/worktree', () => ({ removeWorktree: vi.fn() }))

import { artifactWorkspacePath } from '../electron/services/artifactCwd'
import { clearSessionState, restoreSessionValues } from '../electron/session/sessionHost'
import { formatRemoteWorkspaceKey } from '../src/lib/workspaceLocation'

afterEach(() => {
  clearSessionState()
})

describe('artifactWorkspacePath', () => {
  it('is null without a session or deferred workspace', () => {
    expect(artifactWorkspacePath()).toBeNull()
  })

  it('uses the worktree, not the root checkout, for a worktree session', () => {
    restoreSessionValues({
      cwd: '/repo/.worktrees/feat',
      rootCwd: '/repo',
      sessionFile: null,
      sessionId: null,
    })
    expect(artifactWorkspacePath()).toBe('/repo/.worktrees/feat')
  })

  it('uses the session cwd for a normal session', () => {
    restoreSessionValues({ cwd: '/repo', sessionFile: null, sessionId: null })
    expect(artifactWorkspacePath()).toBe('/repo')
  })

  it('skips remote workspaces', () => {
    restoreSessionValues({
      cwd: formatRemoteWorkspaceKey('target-1', '/home/me/repo'),
      sessionFile: null,
      sessionId: null,
    })
    expect(artifactWorkspacePath()).toBeNull()
  })
})
