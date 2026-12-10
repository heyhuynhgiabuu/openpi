import { execFileSync, spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getRemoteGitBranch,
  getRemoteGitBranchBase,
  getRemoteGitFileDiff,
  getRemoteGitStatus,
} from '../electron/git/remoteGit'
import type { DurableMainHost } from '../electron/session/durableMainHost'

const tempDirs: string[] = []
const VIRTUAL_ROOT = '/srv/repo'

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'OpenPi Test',
      GIT_AUTHOR_EMAIL: 'test@openpi.dev',
      GIT_COMMITTER_NAME: 'OpenPi Test',
      GIT_COMMITTER_EMAIL: 'test@openpi.dev',
    },
  })
}

function createRealGitHost(repoDir: string): DurableMainHost {
  const realRepo = fs.realpathSync.native(repoDir)
  const toHostPath = (remotePosixPath: string): string => {
    const rel = path.posix.relative(VIRTUAL_ROOT, remotePosixPath)
    if (rel === '..' || rel.startsWith('../')) return remotePosixPath
    return rel ? path.join(realRepo, ...rel.split('/')) : realRepo
  }
  const toRemotePath = (hostPath: string): string => {
    const nativePath = fs.realpathSync.native(hostPath)
    const normRoot = realRepo.replace(/[\\/]+$/, '')
    const matches =
      process.platform === 'win32'
        ? nativePath.toLowerCase().startsWith(normRoot.toLowerCase())
        : nativePath.startsWith(normRoot)
    if (!matches) return VIRTUAL_ROOT
    const tail = nativePath.slice(normRoot.length).replace(/^[\\/]+/, '')
    return tail ? path.posix.join(VIRTUAL_ROOT, ...tail.split(/[\\/]+/)) : VIRTUAL_ROOT
  }

  return {
    getRemoteExecutionEnv: vi.fn(async () => ({
      canonicalPath: async (p: string) => {
        try {
          const resolved = fs.realpathSync.native(toHostPath(p))
          return { ok: true as const, value: toRemotePath(resolved) }
        } catch {
          return { ok: false as const, error: { code: 'not_found', message: 'missing' } }
        }
      },
      fileInfo: async (p: string) => {
        try {
          const stat = fs.statSync(toHostPath(p))
          return {
            ok: true as const,
            value: {
              kind: stat.isFile() ? 'file' : 'directory',
              name: path.posix.basename(p),
              size: stat.size,
            },
          }
        } catch {
          return { ok: false as const, error: { code: 'not_found', message: 'missing' } }
        }
      },
      readTextFile: async (p: string) => {
        try {
          return { ok: true as const, value: fs.readFileSync(toHostPath(p), 'utf8') }
        } catch {
          return { ok: false as const, error: { code: 'not_found', message: 'missing' } }
        }
      },
      exec: async (
        command: string | readonly string[],
        options?: {
          cwd?: string
          onOutput?: (text: string, ctx: unknown, info: { stream: string }) => void
        }
      ) => {
        const argv = Array.isArray(command) ? [...command] : [command]
        const [bin, ...args] = argv
        const cwd = options?.cwd ? toHostPath(options.cwd) : realRepo
        const res = spawnSync(bin, args, { cwd, encoding: 'utf8' })
        let stdout = res.stdout ?? ''
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel' && stdout.trim()) {
          stdout = `${toRemotePath(stdout.trim())}\n`
        }
        if (stdout) options?.onOutput?.(stdout, {}, { stream: 'stdout' })
        return { ok: true as const, value: { exitCode: res.status ?? 1 } }
      },
    })),
  } as unknown as DurableMainHost
}

describe('Phase 9.3 remote Git real-git integration', () => {
  it('parses real git status, branch, base, diffs (including subfolder workspaces), and blocks ref injection', async () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-remote-git-'))
    tempDirs.push(repoDir)

    git(repoDir, ['init', '-b', 'main'])
    git(repoDir, ['config', 'core.autocrlf', 'false'])
    fs.mkdirSync(path.join(repoDir, 'packages', 'app'), { recursive: true })
    fs.writeFileSync(path.join(repoDir, 'packages', 'app', 'main.ts'), 'export const v = 1\n')
    fs.writeFileSync(path.join(repoDir, 'staged.ts'), 'export const s = 1\n')
    git(repoDir, ['add', 'packages/app/main.ts', 'staged.ts'])
    git(repoDir, ['commit', '-m', 'init'])

    git(repoDir, ['checkout', '-b', 'feat/remote'])
    fs.writeFileSync(path.join(repoDir, 'branch.ts'), 'export const b = 1\n')
    git(repoDir, ['add', 'branch.ts'])
    git(repoDir, ['commit', '-m', 'branch change'])

    fs.writeFileSync(
      path.join(repoDir, 'packages', 'app', 'main.ts'),
      'export const v = 2\nexport const w = 3\n'
    )
    fs.writeFileSync(path.join(repoDir, 'staged.ts'), 'export const s = 2\n')
    git(repoDir, ['add', 'staged.ts'])
    fs.writeFileSync(path.join(repoDir, 'untracked.txt'), 'hello\nworld\n')

    const subKey = `ssh://local-test/${VIRTUAL_ROOT}/packages/app`
    const host = createRealGitHost(repoDir)

    expect(await getRemoteGitBranch(host, subKey)).toBe('feat/remote')
    expect(await getRemoteGitBranchBase(host, subKey)).toBe('main')

    const status = await getRemoteGitStatus(host, subKey)
    expect(status?.branch).toBe('feat/remote')
    expect(status?.hasConflicts).toBe(false)
    expect(
      status?.files.map((f) => `${f.status}:${f.staged ? 'S' : 'U'}:${f.path}`).sort()
    ).toEqual(['?:U:untracked.txt', 'M:S:staged.ts', 'M:U:packages/app/main.ts'])

    // Subfolder workspace resolves repo-root-relative paths cleanly via rev-parse --show-toplevel.
    const unstaged = await getRemoteGitFileDiff(host, subKey, 'packages/app/main.ts', {
      scope: 'unstaged',
    })
    expect(unstaged.oldContent).toBe('export const v = 1\n')
    expect(unstaged.newContent).toBe('export const v = 2\nexport const w = 3\n')
    expect(unstaged.totalAdded).toBe(2)
    expect(unstaged.totalRemoved).toBe(1)

    const staged = await getRemoteGitFileDiff(host, subKey, 'staged.ts', { scope: 'staged' })
    expect(staged.oldContent).toBe('export const s = 1\n')
    expect(staged.newContent).toBe('export const s = 2\n')

    const branchDiff = await getRemoteGitFileDiff(host, subKey, 'branch.ts', {
      scope: 'branch',
      baseBranch: 'main',
    })
    expect(branchDiff.rawPatch).toContain('+export const b = 1')

    const untracked = await getRemoteGitFileDiff(host, subKey, 'untracked.txt', { scope: 'auto' })
    expect(untracked.isNew).toBe(true)
    expect(untracked.totalAdded).toBe(2)

    const injectedPath = path.join(repoDir, 'pwned-by-flag.txt')
    const injected = await getRemoteGitFileDiff(host, subKey, 'branch.ts', {
      scope: 'branch',
      baseBranch: `--output=${injectedPath}`,
    })
    expect(injected.rawPatch).toBe('')
    expect(fs.existsSync(injectedPath)).toBe(false)
  }, 20_000)
})
