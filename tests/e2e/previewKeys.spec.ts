import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, type Page, test } from '@playwright/test'

/**
 * File-preview Escape and Find act on the preview only, not on keys meant for elsewhere.
 */
test('Escape and Ctrl+F outside a file preview leave it alone', async () => {
  test.skip(process.platform !== 'darwin', 'Ctrl+F vs Cmd+F is the macOS split')
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives a real Electron session)'
  )
  test.setTimeout(90_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-pvkeys-e2e-'))
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-pvkeys-ws-')))
  fs.writeFileSync(path.join(workspace, 'notes.md'), '# notes\n')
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

    const pane = page.locator('.file-preview-pane:visible')
    const findBar = page.locator('.fv-find-bar')
    await page.locator('.rp-overview-item', { hasText: 'Files' }).click()
    await page.locator('.ftree-row', { hasText: 'notes.md' }).click()
    await expect(pane).toHaveCount(1, { timeout: 15_000 })

    // Escape in the composer (also the Interrupt key) leaves the file open.
    await page.locator('textarea').first().click()
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    await expect(pane).toHaveCount(1)

    // Ctrl+F in the terminal is readline's forward-char, not the file's Find bar.
    await page.keyboard.press('Meta+J')
    const term = page.locator('.terminal-panel .xterm').first()
    await expect(term).toBeVisible({ timeout: 15_000 })
    await term.click()
    await page.keyboard.press('Control+F')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    await expect(findBar).toHaveCount(0)
    await expect(pane).toHaveCount(1)

    // Inside the pane, Cmd+F still opens Find, and Escape there still closes the file.
    await pane.click({ position: { x: 120, y: 160 } })
    await page.keyboard.press('Meta+F')
    await expect(findBar).toBeVisible()
    await expect(findBar.locator('input').first()).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(findBar).toHaveCount(0)
    await expect(pane).toHaveCount(1)
    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true })
      await page.screenshot({ path: path.join(screenshotDir, 'preview-keys.png') })
    }
    await pane.click({ position: { x: 120, y: 160 } })
    await page.keyboard.press('Escape')
    await expect(pane).toHaveCount(0)
  } finally {
    await app.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
