import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, type Page, test } from '@playwright/test'

function initRepo(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-wt-repo-')))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  git('init', '-b', 'main')
  git('config', 'user.email', 'wt-e2e@openpi.test')
  git('config', 'user.name', 'OpenPi Worktree E2E')
  fs.writeFileSync(path.join(dir, 'README.md'), '# worktree e2e\n')
  git('add', 'README.md')
  git('commit', '-m', 'chore: seed worktree fixture')
  return dir
}

async function pwd(page: Page): Promise<string> {
  const result = await page.evaluate(() => window.openpi.bash('node -p "process.cwd()"', true))
  return result.output.trim()
}

test('a worktree session keeps running in its worktree after re-opens and a reload', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives a real Electron worktree session)'
  )
  test.setTimeout(120_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-wt-e2e-'))
  const repo = initRepo()
  const home = path.join(profile, 'home')
  fs.mkdirSync(home, { recursive: true })
  const { PI_CODING_AGENT_DIR: _ignoredAgentDir, ...inheritedEnv } = process.env
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined

  try {
    app = await electron.launch({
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
    const page = await app.firstWindow()
    await expect(page.locator('#root')).not.toBeEmpty()
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, repo)
    await page.evaluate(async () => {
      await window.openpi.pickWorkspace()
    })
    await expect(page.locator('textarea').first()).toBeVisible({ timeout: 60_000 })

    const ready = await page.evaluate(
      (ws) =>
        new Promise<{ cwd: string; sessionFile: string | null }>((resolve, reject) => {
          const off = window.openpi.onSessionReady((payload) => {
            if (payload.rootCwd !== ws) return
            off()
            resolve({ cwd: payload.cwd, sessionFile: payload.sessionFile })
          })
          window.openpi.newSession(ws, 'worktree').catch(reject)
        }),
      repo
    )
    const worktree = fs.realpathSync(ready.cwd)
    expect(worktree).not.toBe(repo)
    expect(ready.sessionFile).toMatch(/^durable:\/\//)
    const sessionFile = ready.sessionFile ?? ''

    // The conversation view subscribes on open, which re-opens the conversation in main.
    await expect.poll(() => pwd(page), { timeout: 15_000 }).toBe(worktree)

    await page.evaluate(
      (file) => window.openpi.getSessionMessages(file, { limit: 10 }),
      sessionFile
    )
    expect(await pwd(page)).toBe(worktree)

    // Reload: check what the renderer's own restore leaves behind before any explicit re-open.
    await page.reload()
    await expect(page.locator('textarea').first()).toBeVisible({ timeout: 60_000 })
    await expect.poll(() => pwd(page), { timeout: 15_000 }).toBe(worktree)
    await page.evaluate(
      (file) => window.openpi.getSessionMessages(file, { limit: 10 }),
      sessionFile
    )
    expect(await pwd(page)).toBe(worktree)
  } finally {
    await app?.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(repo, { recursive: true, force: true })
  }
})
