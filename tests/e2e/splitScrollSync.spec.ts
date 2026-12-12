import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, type Page, test } from '@playwright/test'

/**
 * In markdown split view, scrolling either side scrolls the other. CM6 scrolls `.cm-scroller`,
 * so the sync used to read and write the non-scrolling `.cm-editor` and did nothing.
 */
function initWorkspace(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-scroll-ws-')))
  const sections = Array.from({ length: 400 }, (_, i) => `## Section ${i}\n\nParagraph ${i}.\n`)
  fs.writeFileSync(path.join(dir, 'long.md'), sections.join('\n'))
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  return dir
}

const EDITOR = '.fv-split-wrap .cm-scroller'
const PREVIEW = '.fv-split-preview-content'

function scrollTopOf(page: Page, selector: string): Promise<number> {
  return page.locator(selector).evaluate((el) => el.scrollTop)
}

/** How far down a pane is scrolled, from 0 (top) to 1 (bottom). */
function scrollFractionOf(page: Page, selector: string): Promise<number> {
  return page
    .locator(selector)
    .evaluate((el) => el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight))
}

test('split view keeps the editor and the preview scrolled together', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron split view)'
  )
  test.setTimeout(120_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-scroll-e2e-'))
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
    const row = page.locator('.side-panel-file-rail').getByText('long.md', { exact: true }).first()
    await expect(row).toBeVisible({ timeout: 15_000 })
    await row.click()
    await page.locator('button[title="Open side-by-side split"]').click()
    await expect(page.locator(EDITOR)).toBeVisible({ timeout: 15_000 })
    await expect
      .poll(() => page.locator(PREVIEW).evaluate((el) => el.scrollHeight > el.clientHeight))
      .toBe(true)

    // Editor -> preview: the preview lands at the same fraction, not just somewhere lower.
    await page.locator(EDITOR).evaluate((el) => {
      el.scrollTop = (el.scrollHeight - el.clientHeight) * 0.3
    })
    await expect.poll(() => scrollFractionOf(page, PREVIEW)).toBeGreaterThan(0.25)
    expect(await scrollFractionOf(page, PREVIEW)).toBeLessThan(0.35)
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'split-scroll-sync.png') })
    }

    // Preview -> editor (after the one-frame echo guard clears).
    await page.waitForTimeout(100)
    await page.locator(PREVIEW).evaluate((el) => {
      el.scrollTop = (el.scrollHeight - el.clientHeight) * 0.7
    })
    await expect.poll(() => scrollFractionOf(page, EDITOR)).toBeGreaterThan(0.65)
    expect(await scrollFractionOf(page, EDITOR)).toBeLessThan(0.75)
    // And back to the top.
    await page.waitForTimeout(100)
    await page.locator(PREVIEW).evaluate((el) => {
      el.scrollTop = 0
    })
    await expect.poll(() => scrollTopOf(page, EDITOR)).toBe(0)
  } finally {
    if (app) await app.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
