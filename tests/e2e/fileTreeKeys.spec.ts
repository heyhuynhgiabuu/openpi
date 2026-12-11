import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, type Page, test } from '@playwright/test'

/**
 * File-tree Delete/Backspace act only while focus is inside the tree.
 */
test('Delete outside the file tree never offers to trash the selected file', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives a real Electron session)'
  )
  test.setTimeout(90_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-ftkeys-e2e-'))
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-ftkeys-ws-')))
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

    await app.evaluate(({ dialog }) => {
      // SAFETY: test-only slot on the main process global, read back below.
      const store = globalThis as typeof globalThis & { __trashPrompts?: string[] }
      const calls: string[] = []
      store.__trashPrompts = calls
      dialog.showMessageBox = async (...args: unknown[]) => {
        const options = args.find(
          (arg): arg is { message: string } =>
            typeof arg === 'object' && arg !== null && 'message' in arg
        )
        calls.push(options?.message ?? '')
        return { response: 0, checkboxChecked: false }
      }
    })
    const prompts = () =>
      app.evaluate(() => {
        // SAFETY: same test-only slot set by the dialog stub above.
        const store = globalThis as typeof globalThis & { __trashPrompts?: string[] }
        return store.__trashPrompts?.length ?? -1
      })

    await page.locator('.rp-overview-item', { hasText: 'Files' }).click()
    const row = page.locator('.ftree-row', { hasText: 'notes.md' })
    await expect(row).toBeVisible({ timeout: 15_000 })
    await row.click()

    // Focus elsewhere (the conversation surface): Backspace/Delete must not offer to trash.
    await page.locator('body').click({ position: { x: 400, y: 300 } })
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Delete')
    await page.waitForTimeout(500)
    expect(await prompts()).toBe(0)

    // Focus on the tree row: Delete still asks (and the stub answers Cancel).
    // A real click on the row leaves focus there, so Delete right after clicking works.
    await row.click()
    expect(await row.evaluate((el) => el === document.activeElement)).toBe(true)
    await page.keyboard.press('Delete')
    await expect.poll(prompts).toBe(1)
    expect(fs.existsSync(path.join(workspace, 'notes.md'))).toBe(true)
    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true })
      await page.screenshot({ path: path.join(screenshotDir, 'filetree-keys.png') })
    }
  } finally {
    await app.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
