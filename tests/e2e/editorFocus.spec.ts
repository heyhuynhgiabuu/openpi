import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

/**
 * Opening a file in edit (Raw) mode puts the cursor in the editor, so typing works without a
 * click first. The pane used to focus `.cm-scroller`, which is not focusable, so the caret
 * went nowhere.
 */
function initWorkspace(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-focus-ws-')))
  fs.writeFileSync(path.join(dir, 'note.md'), '# title\n\nbody\n')
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  return dir
}

test('opening a file in edit mode focuses the editor', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron)'
  )
  test.setTimeout(120_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-focus-e2e-'))
  const workspace = initWorkspace()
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
    }, workspace)
    await page.evaluate(async () => {
      await window.openpi.pickWorkspace()
    })
    await expect(page.locator('textarea').first()).toBeVisible({ timeout: 60_000 })

    await page.locator('.rp-overview-item', { hasText: 'Files' }).click()
    const row = page.locator('.side-panel-file-rail').getByText('note.md', { exact: true }).first()
    await expect(row).toBeVisible({ timeout: 15_000 })
    await row.click()

    await page.locator('.fv-mode-switch button[role="tab"]', { hasText: 'Raw' }).click()
    await expect(page.locator('.cm-content')).toBeVisible({ timeout: 15_000 })

    // No click first: the caret must already be in the editor.
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const active = document.activeElement
            return Boolean(active && active.closest('.cm-editor'))
          }),
        { timeout: 10_000 }
      )
      .toBe(true)

    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End')
    await page.keyboard.type('typed-without-click')
    await expect(page.locator('.cm-content')).toContainText('typed-without-click', {
      timeout: 10_000,
    })
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'editor-autofocus.png') })
    }
  } finally {
    if (app) await app.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
