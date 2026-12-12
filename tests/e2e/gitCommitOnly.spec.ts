import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

/**
 * A commit from the Git panel contains only the files it names. A protected file staged
 * elsewhere (the agent, a terminal) stays staged and never rides along (#211), and a staged
 * rename selected by its destination still removes the old path. A partly staged file
 * commits only its staged part.
 */
test('a Git panel commit leaves a file staged elsewhere out of the commit', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives a real Electron session)'
  )
  test.setTimeout(90_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-commit-e2e-'))
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-commit-repo-')))
  // The app polls `git status`, which briefly holds index.lock; retry our own git on that.
  const git = (...args: string[]): string => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return execFileSync('git', args, {
          cwd: repo,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (err) {
        if (attempt >= 20 || !String(err).includes('index.lock')) throw err
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
      }
    }
  }
  git('init', '-b', 'main')
  git('config', 'user.email', 'commit-e2e@openpi.test')
  git('config', 'user.name', 'OpenPi Commit E2E')
  fs.writeFileSync(path.join(repo, 'README.md'), '# commit e2e\n')
  git('add', '--', 'README.md')
  git('commit', '-m', 'seed')

  const home = path.join(profile, 'home')
  fs.mkdirSync(home, { recursive: true })
  const { PI_CODING_AGENT_DIR: _ignoredAgentDir, ...inheritedEnv } = process.env
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${path.join(profile, 'user-data')}`],
    env: {
      ...inheritedEnv,
      HOME: home,
      USERPROFILE: home,
      OPENPI_DISABLE_AUTO_UPDATE: '1',
      PI_OFFLINE: '1',
      PI_SKIP_VERSION_CHECK: '1',
      ANTHROPIC_API_KEY: 'openpi-e2e-unused',
    },
  })

  try {
    const page = await app.firstWindow()
    await expect(page.locator('#root')).not.toBeEmpty()
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, repo)
    await page.evaluate(async () => {
      await window.openpi.pickWorkspace()
    })
    await expect(page.locator('textarea').first()).toBeVisible({ timeout: 60_000 })

    // Staged from outside the panel, as the agent or a terminal would.
    fs.writeFileSync(path.join(repo, '.env'), 'TOKEN=not-a-real-secret\n')
    git('add', '--', '.env')
    fs.writeFileSync(path.join(repo, 'feature.txt'), 'feature\n')

    await page.evaluate(() => window.openpi.git.commit(['feature.txt'], 'add feature', false))

    expect(git('show', '--name-only', '--format=', 'HEAD').trim()).toBe('feature.txt')
    expect(git('diff', '--cached', '--name-only').trim()).toBe('.env')

    // The panel lists a staged rename once, under its destination; the commit takes both sides.
    git('mv', 'README.md', 'GUIDE.md')
    await page.evaluate(() => window.openpi.git.commit(['GUIDE.md'], 'rename readme', false))

    expect(git('ls-tree', '--name-only', 'HEAD').trim().split('\n')).toEqual([
      'GUIDE.md',
      'feature.txt',
    ])
    expect(git('diff', '--cached', '--name-only').trim()).toBe('.env')

    // Part of a file staged (as hunk staging leaves it): the commit takes only that part (#262).
    fs.writeFileSync(path.join(repo, 'feature.txt'), 'feature\nstaged\n')
    git('add', '--', 'feature.txt')
    fs.writeFileSync(path.join(repo, 'feature.txt'), 'feature\nstaged\nunstaged\n')
    await page.evaluate(() => window.openpi.git.commit(['feature.txt'], 'staged part', false))

    expect(git('show', 'HEAD:feature.txt')).toBe('feature\nstaged\n')
    expect(git('diff', '--name-only').trim()).toBe('feature.txt')
    expect(git('diff', '--cached', '--name-only').trim()).toBe('.env')
  } finally {
    await app.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(repo, { recursive: true, force: true })
  }
})
