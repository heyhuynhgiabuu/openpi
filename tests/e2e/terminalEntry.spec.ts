import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, type Page, test } from '@playwright/test'

/**
 * The terminal has no top-bar button: it opens from the Overview card, and ⌘J toggles it.
 */
test('the terminal opens from Overview and ⌘J, with no top-bar button', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives a real Electron session)'
  )
  test.skip(process.platform !== 'darwin', 'the default toggle binding is Cmd+J')
  test.setTimeout(90_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-terminal-e2e-'))
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-terminal-ws-')))
  const home = path.join(profile, 'home')
  fs.mkdirSync(home, { recursive: true })
  const screenshotDir = process.env.OPENPI_E2E_SCREENSHOT_DIR?.trim() || null
  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && entry[0] !== 'PI_CODING_AGENT_DIR'
    )
  )
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${path.join(profile, 'user-data')}`],
    env: {
      ...inheritedEnv,
      HOME: home,
      USERPROFILE: home,
      OPENPI_DISABLE_AUTO_UPDATE: '1',
      PI_OFFLINE: '1',
      PI_SKIP_VERSION_CHECK: '1',
      // A dummy key is enough to create a conversation; nothing is sent offline.
      ANTHROPIC_API_KEY: 'openpi-e2e-unused',
    },
  })
  const readyFor = (page: Page, trigger: () => Promise<void>) =>
    Promise.all([
      page.evaluate(
        () =>
          new Promise<string | null>((resolve) => {
            const off = window.openpi.onSessionReady((payload) => {
              if (!payload.sessionFile) return
              off()
              resolve(payload.sessionFile)
            })
          })
      ),
      trigger(),
    ]).then(([file]) => file)

  try {
    const page = await app.firstWindow()
    await expect(page.locator('#root')).not.toBeEmpty()
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, workspace)
    await page.evaluate(async () => {
      await window.openpi.pickWorkspace()
    })
    await readyFor(page, () =>
      page.evaluate((ws) => window.openpi.newSession(ws, 'local'), workspace)
    )
    await expect(page.locator('textarea').first()).toBeVisible({ timeout: 30_000 })

    await expect(page.getByRole('button', { name: 'Toggle Terminal' })).toHaveCount(0)
    const panel = page.locator('.terminal-panel')
    await expect(panel).toHaveCount(0)
    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true })
      await page.screenshot({ path: path.join(screenshotDir, 'topbar-no-terminal.png') })
    }

    await page.locator('.rp-overview-item', { hasText: 'Terminal' }).click()
    await expect(panel).toBeVisible({ timeout: 10_000 })

    await page.locator('body').click()
    await page.keyboard.press('Meta+J')
    await expect(panel).toHaveCount(0)
    await page.keyboard.press('Meta+J')
    await expect(panel).toBeVisible({ timeout: 10_000 })
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'terminal-open.png') })
    }
  } finally {
    await app.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
