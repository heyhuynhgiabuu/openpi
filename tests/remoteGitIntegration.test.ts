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
  const realRepo = fs.realpathSync(repoDir)
  return {
    getRemoteExecutionEnv: vi.fn(async () => ({
      canonicalPath: async (p: string) => {
        try {
          return { ok: true as const, value: fs.realpathSync(p) }
        } catch {
          return { ok: false as const, error: { code: 'not_found', message: 'missing' } }
        }
      },
      fileInfo: async (p: string) => {
        try {
          const stat = fs.statSync(p)
          return {
            ok: true as const,
            value: {
              kind: stat.isFile() ? 'file' : 'directory',
              name: path.basename(p),
              size: stat.size,
            },
          }
        } catch {
          return { ok: false as const, error: { code: 'not_found', message: 'missing' } }
        }
      },
      readTextFile: async (p: string) => {
        try {
          return { ok: true as const, value: fs.readFileSync(p, 'utf8') }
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
        const res = spawnSync(bin, args, { cwd: options?.cwd ?? realRepo, encoding: 'utf8' })
        if (res.stdout) options?.onOutput?.(res.stdout, {}, { stream: 'stdout' })
        return { ok: true as const, value: { exitCode: res.status ?? 1 } }
      },
    })),
  } as unknown as DurableMainHost
}

describe('Phase 9.3 remote Git real-git integration', () => {
  it('parses real git status, branch, base, staged/unstaged/branch/untracked diffs, and blocks ref injection', async () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-remote-git-'))
    tempDirs.push(repoDir)

    git(repoDir, ['init', '-b', 'main'])
    fs.writeFileSync(path.join(repoDir, 'app.ts'), 'export const v = 1\n')
    fs.writeFileSync(path.join(repoDir, 'staged.ts'), 'export const s = 1\n')
    git(repoDir, ['add', 'app.ts', 'staged.ts'])
    git(repoDir, ['commit', '-m', 'init'])

    git(repoDir, ['checkout', '-b', 'feat/remote'])
    fs.writeFileSync(path.join(repoDir, 'branch.ts'), 'export const b = 1\n')
    git(repoDir, ['add', 'branch.ts'])
    git(repoDir, ['commit', '-m', 'branch change'])

    // Unstaged modification, staged modification, and untracked file.
    fs.writeFileSync(path.join(repoDir, 'app.ts'), 'export const v = 2\nexport const w = 3\n')
    fs.writeFileSync(path.join(repoDir, 'staged.ts'), 'export const s = 2\n')
    git(repoDir, ['add', 'staged.ts'])
    fs.writeFileSync(path.join(repoDir, 'untracked.txt'), 'hello\nworld\n')

    const key = `ssh://local-test/${fs.realpathSync(repoDir)}`
    const host = createRealGitHost(repoDir)

    expect(await getRemoteGitBranch(host, key)).toBe('feat/remote')
    expect(await getRemoteGitBranchBase(host, key)).toBe('main')

    const status = await getRemoteGitStatus(host, key)
    expect(status?.branch).toBe('feat/remote')
    expect(status?.hasConflicts).toBe(false)
    expect(
      status?.files.map((f) => `${f.status}:${f.staged ? 'S' : 'U'}:${f.path}`).sort()
    ).toEqual(['?:U:untracked.txt', 'M:S:staged.ts', 'M:U:app.ts'])

    const unstaged = await getRemoteGitFileDiff(host, key, 'app.ts', { scope: 'unstaged' })
    expect(unstaged.oldContent).toBe('export const v = 1\n')
    expect(unstaged.newContent).toBe('export const v = 2\nexport const w = 3\n')
    expect(unstaged.totalAdded).toBe(2)
    expect(unstaged.totalRemoved).toBe(1)

    const staged = await getRemoteGitFileDiff(host, key, 'staged.ts', { scope: 'staged' })
    expect(staged.oldContent).toBe('export const s = 1\n')
    expect(staged.newContent).toBe('export const s = 2\n')

    const branchDiff = await getRemoteGitFileDiff(host, key, 'branch.ts', {
      scope: 'branch',
      baseBranch: 'main',
    })
    expect(branchDiff.rawPatch).toContain('+export const b = 1')

    const untracked = await getRemoteGitFileDiff(host, key, 'untracked.txt', { scope: 'auto' })
    expect(untracked.isNew).toBe(true)
    expect(untracked.totalAdded).toBe(2)

    const injectedPath = path.join(repoDir, 'pwned-by-flag.txt')
    const injected = await getRemoteGitFileDiff(host, key, 'branch.ts', {
      scope: 'branch',
      baseBranch: `--output=${injectedPath}`,
    })
    expect(injected.rawPatch).toBe('')
    expect(fs.existsSync(injectedPath)).toBe(false)
  })
})
