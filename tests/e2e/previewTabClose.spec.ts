import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

/**
 * Closing a preview tab before the active one must keep the same file active.
 * The index used to stay put, so the tab to the right took over.
 */
function initWorkspace(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-tabs-ws-')))
  for (const name of ['alpha.md', 'bravo.md', 'charlie.md']) {
    fs.writeFileSync(path.join(dir, name), `# ${name}\n`)
  }
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  return dir
}

test('closing an earlier preview tab keeps the active file', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron preview tabs)'
  )
  test.setTimeout(120_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-tabs-e2e-'))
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
    const rail = page.locator('.side-panel-file-rail')
    for (const name of ['alpha.md', 'bravo.md', 'charlie.md']) {
      const row = rail.getByText(name, { exact: true }).first()
      await expect(row).toBeVisible({ timeout: 15_000 })
      await row.click()
    }

    const tabs = page.locator('.ftb-tabs [role="tab"]')
    const tab = (name: string) => tabs.filter({ hasText: name })
    await expect(tab('charlie.md')).toHaveAttribute('aria-selected', 'true')

    await tab('bravo.md').click()
    await expect(tab('bravo.md')).toHaveAttribute('aria-selected', 'true')

    await page.getByRole('button', { name: 'Close alpha.md' }).click()
    await expect(tab('alpha.md')).toHaveCount(0)
    await expect(tab('bravo.md')).toHaveAttribute('aria-selected', 'true')
    await expect(tab('charlie.md')).toHaveAttribute('aria-selected', 'false')

    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'preview-tab-close.png') })
    }
  } finally {
    if (app) await app.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
