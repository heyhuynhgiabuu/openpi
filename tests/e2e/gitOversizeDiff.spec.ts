import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

/**
 * A large untracked file shows only its start in the Git diff. The UI says so in a note above
 * the diff; the note used to be appended to the file content and render as an added line.
 */
function initRepo(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-bigdiff-ws-')))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  git('init', '-b', 'main')
  git('config', 'user.email', 'bigdiff-e2e@openpi.test')
  git('config', 'user.name', 'OpenPi Big Diff E2E')
  fs.writeFileSync(path.join(dir, 'README.md'), '# repo\n')
  git('add', 'README.md')
  git('commit', '-m', 'seed')
  fs.writeFileSync(path.join(dir, 'big.txt'), `${'x'.repeat(99)}\n`.repeat(6_000))
  return dir
}

test('an oversized untracked file shows a note, not a fake diff line', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives the real Electron Git panel)'
  )
  test.setTimeout(120_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-bigdiff-e2e-'))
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

    await page.locator('.rp-overview-item', { hasText: 'Changes' }).click()
    const row = page.getByText('big.txt', { exact: true }).first()
    await expect(row).toBeVisible({ timeout: 15_000 })
    await row.click()

    const note = page.locator('.diff-truncated-note').first()
    await expect(note).toBeVisible({ timeout: 15_000 })
    await expect(note).toContainText('Staging adds the whole file')
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'git-oversize-diff.png') })
    }
    await expect(page.getByText('preview truncated', { exact: false })).toHaveCount(0)
  } finally {
    if (app) await app.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(repo, { recursive: true, force: true })
  }
})
