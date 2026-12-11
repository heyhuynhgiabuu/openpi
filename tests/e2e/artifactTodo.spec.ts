import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, type Page, test } from '@playwright/test'

function initTodoWorkspace(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-todo-ws-')))
  fs.mkdirSync(path.join(dir, '.pi', 'artifacts'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, '.pi', 'artifacts', 'TODO.md'),
    '- [ ] e2e open item\n- [x] e2e done item\n'
  )
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  return dir
}

async function expectTray(page: Page) {
  const tray = page.locator('section[aria-label="Active TODOs"]')
  await expect(tray).toBeVisible({ timeout: 15_000 })
  await expect(tray).toContainText('e2e open item')
  await expect(tray).not.toContainText('e2e done item')
}

test('TODO tray survives renderer reload and app relaunch without a file change', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives the real Electron artifact tray)'
  )
  test.setTimeout(120_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-todo-e2e-'))
  const workspace = initTodoWorkspace()
  const home = path.join(profile, 'home')
  fs.mkdirSync(home, { recursive: true })
  const screenshotDir = process.env.OPENPI_E2E_SCREENSHOT_DIR?.trim() || null
  if (screenshotDir) fs.mkdirSync(screenshotDir, { recursive: true })
  const shot = async (page: Page, name: string) => {
    if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, name) })
  }

  const { PI_CODING_AGENT_DIR: _ignoredAgentDir, ...inheritedEnv } = process.env
  const launch = () =>
    electron.launch({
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

  let app: Awaited<ReturnType<typeof launch>> | undefined
  try {
    app = await launch()
    let page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.locator('#root')).not.toBeEmpty()
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, workspace)
    await page.evaluate(async () => {
      await window.openpi.pickWorkspace()
    })
    await expectTray(page)
    await shot(page, '1-after-open.png')

    // Reload: the file is unchanged, so only a re-send on load can bring the list back.
    await page.reload()
    await expect(page.locator('#root')).not.toBeEmpty()
    await expectTray(page)
    await shot(page, '2-after-reload.png')

    // Relaunch: the watcher's first emit races the renderer load.
    await app.close()
    // Cleared so a failed relaunch does not close the old instance twice in `finally`.
    app = undefined
    app = await launch()
    page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 800 })
    await expectTray(page)
    await shot(page, '3-after-relaunch.png')
  } finally {
    await app?.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
