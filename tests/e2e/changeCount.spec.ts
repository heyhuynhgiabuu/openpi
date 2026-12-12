import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

/**
 * The TopBar count and the Review badge show distinct changed files, like the Git panel. They
 * used to add the untracked count to a total that already held it, so one new file showed as 2.
 */
function initRepo(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-count-ws-')))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  git('init', '-b', 'main')
  git('config', 'user.email', 'count-e2e@openpi.test')
  git('config', 'user.name', 'OpenPi Count E2E')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n')
  git('add', 'a.txt')
  git('commit', '-m', 'seed')
  // One partly staged file (listed staged and unstaged) and one untracked file: two changes.
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n')
  git('add', 'a.txt')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  fs.writeFileSync(path.join(dir, 'new.txt'), 'new\n')
  return dir
}

test('change counts show each changed file once', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives the real Electron TopBar and Review pane)'
  )
  test.setTimeout(120_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-count-e2e-'))
  const repo = initRepo()
  const home = path.join(profile, 'home')
  fs.mkdirSync(home, { recursive: true })
  const screenshotDir = process.env.OPENPI_E2E_SCREENSHOT_DIR?.trim() || null
  if (screenshotDir) fs.mkdirSync(screenshotDir, { recursive: true })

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
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.locator('#root')).not.toBeEmpty()

    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, repo)
    await page.evaluate(async () => {
      await window.openpi.pickWorkspace()
    })
    await expect(page.locator('textarea').first()).toBeVisible({ timeout: 60_000 })

    await expect(page.locator('.topbar-change-count')).toHaveText('2', { timeout: 15_000 })
    await page.locator('.rp-overview-item', { hasText: 'Changes' }).click()
    await expect(page.locator('.rp-badge').first()).toHaveText('2', { timeout: 15_000 })
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'change-count.png') })
    }
  } finally {
    if (app) await app.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(repo, { recursive: true, force: true })
  }
})
