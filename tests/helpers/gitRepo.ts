import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import simpleGit from 'simple-git'

export const GIT_TEST_TIMEOUT_MS = 20_000

const WIN_RETRYABLE_RM_CODES = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY'])

/**
 * Remove a temporary git directory with retries. On Windows CI, AV/indexer
 * handles can briefly linger past test teardown; ignore only those residual
 * platform errors so cleanup never masks passing assertions.
 */
export function rmDirWithRetry(dir: string | undefined): void {
  if (!dir || !fs.existsSync(dir)) return
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 })
  } catch (err) {
    const code =
      err instanceof Error && 'code' in err && typeof err.code === 'string' ? err.code : undefined
    if (process.platform === 'win32' && code && WIN_RETRYABLE_RM_CODES.has(code)) return
    throw err
  }
}

export interface TestRepo {
  /** Absolute path to the repository root. */
  cwd: string
  git: ReturnType<typeof simpleGit>
  /** Write a file (creating parent directories) and return its repo-relative path. */
  write(relativePath: string, contents: string): string
  /** Stage and commit everything, using a fixed test identity. */
  commit(message: string): Promise<void>
  /** Stage everything. */
  stage(): Promise<void>
  cleanup(): void
}

/** Create a temporary git repository with `main` checked out and one commit. */
export async function createTestRepo(initialFiles: Record<string, string> = {}): Promise<TestRepo> {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-git-'))
  const git = simpleGit({ baseDir: cwd })
  await git.init()
  await git.addConfig('user.email', 'test@example.com')
  await git.addConfig('user.name', 'Test User')
  await git.addConfig('commit.gpgsign', 'false')
  await git.branch(['-M', 'main']).catch(() => undefined)

  const write = (relativePath: string, contents: string): string => {
    const full = path.join(cwd, relativePath)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, contents, 'utf-8')
    return relativePath
  }

  for (const [relativePath, contents] of Object.entries(initialFiles)) write(relativePath, contents)

  const stage = async () => {
    await git.add('.')
  }
  const commit = async (message: string) => {
    await git.commit(message)
  }

  if (Object.keys(initialFiles).length > 0) {
    await stage()
    await commit('initial')
  }

  return {
    cwd,
    git,
    write,
    commit,
    stage,
    cleanup: () => {
      rmDirWithRetry(cwd)
    },
  }
}
