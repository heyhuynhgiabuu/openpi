import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

/**
 * Changes surface e2e (merged from changeCount / reviewUntrackedDelta /
 * gitOversizeDiff — one launch):
 * - The TopBar count and the Review badge show each changed file once; one
 *   untracked file used to show as 2.
 * - A Review card for an untracked file shows its real `+N` once the diff
 *   loads — Git has no line counts for untracked files, so it read `+0 −0`.
 * - An oversized untracked file shows a truncation note, not a fake diff line.
 */
function initRepo(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-changes-ws-')))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  git('init', '-b', 'main')
  git('config', 'user.email', 'changes-e2e@openpi.test')
  git('config', 'user.name', 'OpenPi Changes E2E')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n')
  git('add', 'a.txt')
  git('commit', '-m', 'seed')
  // a.txt partly staged, plus two untracked files: three distinct changes.
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n')
  git('add', 'a.txt')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  fs.writeFileSync(path.join(dir, 'new.txt'), 'first\nsecond\n')
  fs.writeFileSync(path.join(dir, 'big.txt'), `${'x'.repeat(99)}\n`.repeat(6_000))
  return dir
}

test('change counts, untracked line counts and oversized notes in the Changes pane', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives the real Electron TopBar and Review pane)'
  )
  test.setTimeout(120_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-changes-e2e-'))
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

    // TopBar count and Review badge count distinct paths once each.
    await expect(page.locator('.topbar-change-count')).toHaveText('3', { timeout: 15_000 })
    await page.locator('.rp-overview-item', { hasText: 'Changes' }).click()
    await expect(page.locator('.rp-badge').first()).toHaveText('3', { timeout: 15_000 })

    // The untracked card shows its real +N once the diff loads.
    const newRow = page.getByText('new.txt', { exact: true }).first()
    await expect(newRow).toBeVisible({ timeout: 15_000 })
    await newRow.click()
    const card = page.locator('.review-file-card', { hasText: 'new.txt' }).first()
    await expect(card).toBeVisible({ timeout: 15_000 })
    await expect(card.locator('.review-file-delta')).toHaveText('+2', { timeout: 15_000 })

    // The oversized untracked file shows a note, not a fake diff line.
    const bigRow = page.getByText('big.txt', { exact: true }).first()
    await expect(bigRow).toBeVisible({ timeout: 15_000 })
    await bigRow.click()
    const note = page.locator('.diff-truncated-note').first()
    await expect(note).toBeVisible({ timeout: 15_000 })
    await expect(note).toContainText('Staging adds the whole file')
    await expect(page.getByText('preview truncated', { exact: false })).toHaveCount(0)
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'changes-pane.png') })
    }
  } finally {
    if (app) await app.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(repo, { recursive: true, force: true })
  }
})
