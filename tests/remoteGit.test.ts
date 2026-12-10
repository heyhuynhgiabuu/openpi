import { describe, expect, it, vi } from 'vitest'
import { registerGitIpc } from '../electron/git/ipc'
import {
  getRemoteGitBranch,
  getRemoteGitBranchBase,
  getRemoteGitFileDiff,
  getRemoteGitStatus,
} from '../electron/git/remoteGit'
import {
  buildWorkspaceStatusMap,
  parseNumstatZ,
  parseRemoteGitStatus,
  sanitizeGitRef,
} from '../electron/git/remoteGitParse'
import type { DurableMainHost } from '../electron/session/durableMainHost'
import { IPC } from '../src/lib/ipc'

function createExecHost(
  responder: (args: readonly string[]) => { exitCode: number; stdout: string },
  files: Record<string, string> = {}
): DurableMainHost {
  return {
    getRemoteExecutionEnv: vi.fn(async () => ({
      canonicalPath: async (p: string) => ({ ok: true as const, value: p }),
      fileInfo: async (p: string) => {
        const text = files[p]
        if (text === undefined) {
          return { ok: false as const, error: { code: 'not_found', message: 'missing' } }
        }
        return {
          ok: true as const,
          value: { kind: 'file', name: p.split('/').pop() ?? p, size: Buffer.byteLength(text) },
        }
      },
      readTextFile: async (p: string) => {
        const text = files[p]
        if (text === undefined) {
          return { ok: false as const, error: { code: 'not_found', message: 'missing' } }
        }
        return { ok: true as const, value: text }
      },
      exec: async (
        command: string | readonly string[],
        options?: { onOutput?: (text: string, ctx: unknown, info: { stream: string }) => void }
      ) => {
        const argv = Array.isArray(command) ? command : [command]
        expect(argv[0]).toBe('git')
        const res = responder(argv.slice(1))
        if (res.stdout) options?.onOutput?.(res.stdout, {}, { stream: 'stdout' })
        return { ok: true as const, value: { exitCode: res.exitCode } }
      },
    })),
  } as unknown as DurableMainHost
}

describe('Phase 9.3 remote Git parsing', () => {
  it('parses numstat -z including renames and binary files', () => {
    const raw =
      '4\t1\tsrc/app.ts\0' + '-\t-\tassets/logo.png\0' + '2\t3\t\0old name.ts\0new name.ts\0'
    const map = parseNumstatZ(raw)
    expect(map.get('src/app.ts')).toEqual({ added: 4, removed: 1 })
    expect(map.has('assets/logo.png')).toBe(false)
    expect(map.get('new name.ts')).toEqual({ added: 2, removed: 3 })
  })

  it('parses porcelain v1 -z status with ahead/behind, renames, conflicts, and untracked files', () => {
    const porcelain =
      '## feat/ssh...origin/feat/ssh [ahead 2, behind 1]\0' +
      'M  src/staged.ts\0' +
      ' M src/unstaged.ts\0' +
      'R  src/renamed.ts\0src/old.ts\0' +
      'UU src/conflict.ts\0' +
      '?? notes with spaces.md\0'
    const unstaged = '3\t1\tsrc/unstaged.ts\0'
    const staged = '5\t2\tsrc/staged.ts\0' + '1\t0\t\0src/old.ts\0src/renamed.ts\0'

    const status = parseRemoteGitStatus(porcelain, unstaged, staged, 2)
    expect(status.branch).toBe('feat/ssh')
    expect(status.upstream).toBe('origin/feat/ssh')
    expect(status.ahead).toBe(2)
    expect(status.behind).toBe(1)
    expect(status.isDetached).toBe(false)
    expect(status.hasConflicts).toBe(true)
    expect(status.stashCount).toBe(2)
    expect(status.totalAdded).toBe(9)
    expect(status.totalRemoved).toBe(3)
    expect(status.files.map((f) => `${f.status}:${f.staged ? 'S' : 'U'}:${f.path}`)).toEqual([
      'M:S:src/staged.ts',
      'M:U:src/unstaged.ts',
      'R:S:src/renamed.ts',
      'U:S:src/conflict.ts',
      '?:U:notes with spaces.md',
    ])
  })

  it('handles detached HEAD status header cleanly', () => {
    const status = parseRemoteGitStatus('## HEAD (no branch)\0', '', '', 0)
    expect(status).toMatchObject({ branch: 'HEAD', isDetached: true, upstream: null })
  })

  it('recognizes AA and DD merge conflicts and preserves tabs in numstat paths', () => {
    const status = parseRemoteGitStatus(
      '## main\0AA both-added.ts\0DD both-deleted.ts\0',
      '',
      '',
      0
    )
    expect(status.hasConflicts).toBe(true)
    expect(status.files.map((f) => `${f.status}:${f.path}`)).toEqual([
      'U:both-added.ts',
      'U:both-deleted.ts',
    ])

    const map = parseNumstatZ('3\t2\tdir/file\twith\ttab.ts\0')
    expect(map.get('dir/file\twith\ttab.ts')).toEqual({ added: 3, removed: 2 })
  })

  it('rejects unsafe git refs including option injection', () => {
    expect(sanitizeGitRef('main')).toBe('main')
    expect(sanitizeGitRef('origin/release/v1.0')).toBe('origin/release/v1.0')
    expect(sanitizeGitRef('--output=/tmp/pwn')).toBeNull()
    expect(sanitizeGitRef('-n')).toBeNull()
    expect(sanitizeGitRef('main..HEAD')).toBeNull()
    expect(sanitizeGitRef('main@{0}')).toBeNull()
    expect(sanitizeGitRef('main:file')).toBeNull()
    expect(sanitizeGitRef('bad ref')).toBeNull()
  })

  it('maps repo-root git status paths onto subfolder SSH workspaces', () => {
    const files = [
      { path: 'packages/app/main.ts', status: 'M' as const, staged: false, added: 1, removed: 0 },
      { path: 'packages/other/index.ts', status: 'A' as const, staged: true, added: 2, removed: 0 },
    ]
    expect([...buildWorkspaceStatusMap(files, '/srv/repo', '/srv/repo/packages/app')]).toEqual([
      ['main.ts', 'M'],
    ])
    expect([...buildWorkspaceStatusMap(files, '/srv/repo', '/srv/repo')]).toEqual([
      ['packages/app/main.ts', 'M'],
      ['packages/other/index.ts', 'A'],
    ])
  })
})

describe('Phase 9.3 remote Git reader & IPC boundary', () => {
  it('reads remote status, branch, base branch, and scoped diffs', async () => {
    const host = createExecHost(
      (args) => {
        if (args[0] === 'status' && args.includes('--branch')) {
          return { exitCode: 0, stdout: '## main...origin/main\0 M src/app.ts\0?? new.txt\0' }
        }
        if (args[0] === 'diff' && args.includes('--numstat') && !args.includes('--staged')) {
          return { exitCode: 0, stdout: '1\t1\tsrc/app.ts\0' }
        }
        if (args[0] === 'diff' && args.includes('--numstat') && args.includes('--staged')) {
          return { exitCode: 0, stdout: '' }
        }
        if (args[0] === 'stash') return { exitCode: 0, stdout: 'stash@{0}: wip\n' }
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') {
          return { exitCode: 0, stdout: 'main\n' }
        }
        if (args[0] === 'symbolic-ref') return { exitCode: 0, stdout: 'origin/main\n' }
        if (args[0] === 'diff' && args.includes('--') && args.includes('src/app.ts')) {
          return {
            exitCode: 0,
            stdout: '@@ -1 +1 @@\n-old\n+new\n',
          }
        }
        if (args[0] === 'show' && args[1] === ':0:src/app.ts') {
          return { exitCode: 0, stdout: 'old\n' }
        }
        if (args[0] === 'status' && args.includes('new.txt')) {
          return { exitCode: 0, stdout: '?? new.txt\n' }
        }
        return { exitCode: 1, stdout: '' }
      },
      {
        '/srv/app/src/app.ts': 'new\n',
        '/srv/app/new.txt': 'line1\nline2\n',
      }
    )

    const status = await getRemoteGitStatus(host, 'ssh://prod-box//srv/app')
    expect(status?.branch).toBe('main')
    expect(status?.stashCount).toBe(1)
    expect(status?.files).toHaveLength(2)

    expect(await getRemoteGitBranch(host, 'ssh://prod-box//srv/app')).toBe('main')
    expect(await getRemoteGitBranchBase(host, 'ssh://prod-box//srv/app')).toBe('main')

    const diff = await getRemoteGitFileDiff(host, 'ssh://prod-box//srv/app', 'src/app.ts', {
      scope: 'unstaged',
    })
    expect(diff.totalAdded).toBe(1)
    expect(diff.totalRemoved).toBe(1)
    expect(diff.oldContent).toBe('old\n')
    expect(diff.newContent).toBe('new\n')

    const untracked = await getRemoteGitFileDiff(host, 'ssh://prod-box//srv/app', 'new.txt', {
      scope: 'auto',
    })
    expect(untracked.isNew).toBe(true)
    expect(untracked.newContent).toBe('line1\nline2\n')
    expect(untracked.totalAdded).toBe(2)

    // Path traversal and git option injection in baseBranch never execute git.
    const traversal = await getRemoteGitFileDiff(host, 'ssh://prod-box//srv/app', '../etc/passwd')
    expect(traversal.rawPatch).toBe('')
    expect(traversal.newContent).toBeUndefined()

    const execSpy = vi.fn(() => ({ exitCode: 0, stdout: 'should not run' }))
    const spyHost = createExecHost(execSpy)
    const injected = await getRemoteGitFileDiff(spyHost, 'ssh://prod-box//srv/app', 'src/app.ts', {
      scope: 'branch',
      baseBranch: '--output=/tmp/pwn',
    })
    expect(injected.rawPatch).toBe('')
    expect(execSpy).not.toHaveBeenCalled()
  })

  it('returns null instead of rejecting when remote GIT_STATUS throws', async () => {
    const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
    const failingHost = {
      getRemoteExecutionEnv: vi.fn(async () => {
        throw new Error('ssh disconnected')
      }),
    } as unknown as DurableMainHost

    registerGitIpc({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, raw?: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn)
        },
        on: vi.fn(),
      } as unknown as Parameters<typeof registerGitIpc>[0]['ipcMain'],
      getCwd: () => null,
      getDeferredWorkspace: () => null,
      getActiveWorkspace: () => 'ssh://prod-box//srv/app',
      getDurableMainHost: () => failingHost,
      getGitHost: vi.fn(),
      restartGitMonitoring: vi.fn(),
      filterBlockedPaths: vi.fn((paths) => ({ allowed: paths, blocked: [] })),
      confirmHighRiskMutation: vi.fn(async () => false),
      getCommitAgentContext: vi.fn(async () => undefined),
    })

    expect(await handlers.get(IPC.GIT_STATUS)?.({})).toBeNull()
  })

  it('routes read-only GIT_STATUS/GIT_DIFF/GIT_BRANCH_BASE for ssh:// while keeping all Git mutations strictly localOnly', async () => {
    const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
    const getGitHost = vi.fn()
    const durableHost = createExecHost((args) => {
      if (args[0] === 'status' && args.includes('--branch')) {
        return { exitCode: 0, stdout: '## main\0 M README.md\0' }
      }
      if (args[0] === 'symbolic-ref') return { exitCode: 0, stdout: 'origin/main\n' }
      if (args[0] === 'diff' && args.includes('--unified=3')) {
        return { exitCode: 0, stdout: '@@ -1 +1 @@\n-a\n+b\n' }
      }
      return { exitCode: 0, stdout: '' }
    })

    registerGitIpc({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, raw?: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn)
        },
        on: vi.fn(),
      } as unknown as Parameters<typeof registerGitIpc>[0]['ipcMain'],
      getCwd: () => null,
      getDeferredWorkspace: () => null,
      getActiveWorkspace: () => 'ssh://prod-box//srv/app',
      getDurableMainHost: () => durableHost,
      getGitHost,
      restartGitMonitoring: vi.fn(),
      filterBlockedPaths: vi.fn((paths) => ({ allowed: paths, blocked: [] })),
      confirmHighRiskMutation: vi.fn(async () => false),
      getCommitAgentContext: vi.fn(async () => undefined),
    })

    const status = await handlers.get(IPC.GIT_STATUS)?.({})
    expect(status).toMatchObject({
      branch: 'main',
      files: [expect.objectContaining({ path: 'README.md' })],
    })
    const base = await handlers.get(IPC.GIT_BRANCH_BASE)?.({})
    expect(base).toEqual({ base: 'main' })
    const diff = await handlers.get(IPC.GIT_DIFF)?.({}, { path: 'README.md', scope: 'unstaged' })
    expect(diff).toMatchObject({ path: 'README.md', totalAdded: 1, totalRemoved: 1 })

    // Every Git mutation handler stays strictly localOnly (no-op / null, never touches getGitHost).
    expect(await handlers.get(IPC.GIT_STAGE)?.({}, { path: 'README.md' })).toBeUndefined()
    expect(
      await handlers.get(IPC.GIT_COMMIT)?.({}, { paths: ['README.md'], message: 'test' })
    ).toBeUndefined()
    expect(await handlers.get(IPC.GIT_CHECKOUT_BRANCH)?.({}, { branch: 'main' })).toBeNull()
    expect(getGitHost).not.toHaveBeenCalled()
  })
})
