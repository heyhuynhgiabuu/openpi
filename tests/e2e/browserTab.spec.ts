import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, type Page, test } from '@playwright/test'

/**
 * E2E for the in-app Browser tab (#301 slice 1):
 * - "+" → Browser opens the tab; navigating to a local page loads the guest.
 * - Guest has no window.openpi (no preload).
 * - file:// navigation is blocked and does not change the guest URL.
 * - window.open from the page creates no new window.
 * - A cookie set in the guest survives an app relaunch (persist partition).
 * - Opening the command palette hides the guest view.
 */

function initWorkspace(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-bw-ws-')))
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  return dir
}

function serveFixture(): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.setHeader('Set-Cookie', 'openpi-e2e-cookie=alive; Path=/')
    res.end(`<!doctype html><html><body>
<h1 id="marker">OPENPI_BROWSER_FIXTURE</h1>
<script>
  window.__popup = window.open('about:blank')
</script></body></html>`)
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      resolve({ server, url: `http://127.0.0.1:${port}` })
    })
  })
}

async function guestUrls(app: ElectronApp): Promise<string[]> {
  return app.evaluate(({ webContents }) => webContents.getAllWebContents().map((wc) => wc.getURL()))
}

type ElectronApp = Awaited<ReturnType<typeof electron.launch>>

/** Narrowed accessor — the test only calls this while `app` is live. */
function liveApp(app: ElectronApp | undefined): ElectronApp {
  if (!app) throw new Error('Electron app not running')
  return app
}

async function openBrowserTab(page: Page) {
  // Workbench must be live first (composer present, Files rail rendered).
  await expect(page.locator('textarea').first()).toBeVisible({ timeout: 60_000 })
  // The "+" button lives in the preview tab bar, which mounts once the Files
  // surface is open — open it, then use "+" → Browser.
  await page.locator('.rp-overview-item', { hasText: 'Files' }).click()
  await page.locator('.ftb-search').click()
  await page.locator('.new-tab-launcher').getByText('Browser', { exact: true }).click()
  await expect(page.locator('.browser-address')).toBeVisible({ timeout: 15_000 })
}

test('Browser tab loads a local page in a sandboxed guest view', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron)'
  )
  test.setTimeout(120_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-browser-e2e-'))
  const workspace = initWorkspace()
  const home = path.join(profile, 'home')
  fs.mkdirSync(home, { recursive: true })
  const { server, url: fixtureUrl } = await serveFixture()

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

  let app: ElectronApp | undefined
  try {
    app = await launch()
    const launched = app
    const page = await launched.firstWindow()
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.locator('#root')).not.toBeEmpty()
    await liveApp(app).evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, workspace)
    await page.evaluate(async () => {
      await window.openpi.pickWorkspace()
    })

    // Open the Browser tab and navigate to the fixture page.
    await openBrowserTab(page)
    await page.locator('.browser-address').fill(fixtureUrl)
    await page.locator('.browser-address').press('Enter')

    // Guest webContents loads the fixture URL.
    await expect
      .poll(async () => (await guestUrls(liveApp(app))).some((u) => u.startsWith(fixtureUrl)), {
        timeout: 15_000,
      })
      .toBe(true)

    // The guest has no preload: window.openpi is undefined there.
    const hasOpenpi = await liveApp(app).evaluate(async ({ webContents }, prefix) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith(prefix))
      if (!guest) return 'no-guest'
      return guest.executeJavaScript('typeof window.openpi')
    }, fixtureUrl)
    expect(hasOpenpi).toBe('undefined')

    // file:// navigation is blocked: reason shown, guest URL unchanged.
    await page.locator('.browser-address').fill('file:///etc/hosts')
    await page.locator('.browser-address').press('Enter')
    await expect(page.locator('.browser-blocked')).toContainText('not allowed', {
      timeout: 10_000,
    })
    expect((await guestUrls(liveApp(app))).some((u) => u.startsWith(fixtureUrl))).toBe(true)

    // window.open from the page creates no new window — an allowed target
    // folds into the same view instead.
    const countBefore = (await guestUrls(liveApp(app))).length
    await liveApp(app).evaluate(async ({ webContents }, prefix) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith(prefix))
      await guest?.executeJavaScript("window.open('https://example.com')")
    }, fixtureUrl)
    await page.waitForTimeout(500)
    expect((await guestUrls(liveApp(app))).length).toBe(countBefore)
    await expect
      .poll(async () => (await guestUrls(liveApp(app))).some((u) => u.includes('example.com')), {
        timeout: 15_000,
      })
      .toBe(true)

    // Navigate back to the fixture for the visibility + relaunch checks.
    await page.locator('.browser-address').fill(fixtureUrl + '/back')
    await page.locator('.browser-address').press('Enter')
    await expect
      .poll(async () => (await guestUrls(liveApp(app))).some((u) => u.startsWith(fixtureUrl)), {
        timeout: 15_000,
      })
      .toBe(true)

    // Command palette hides the guest view (View.getVisible via contentView).
    const guestVisible = () =>
      liveApp(app).evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const guest = win.contentView.children.find((v) => 'webContents' in v)
        return guest ? guest.getVisible() : null
      })
    expect(await guestVisible()).toBe(true)
    await page.keyboard.press('Shift+Meta+P')
    await expect.poll(guestVisible, { timeout: 10_000 }).toBe(false)
    // Palette open; close it via the backdrop and confirm the view returns.
    await page.locator('.cpal-backdrop').click({ position: { x: 4, y: 4 } })
    await expect.poll(guestVisible, { timeout: 10_000 }).toBe(true)

    // Cookie persists across relaunch with the same user-data-dir.
    await app.close()
    app = undefined
    app = await launch()
    const page2 = await app.firstWindow()
    await expect(page2.locator('#root')).not.toBeEmpty()
    await openBrowserTab(page2)
    await page2.locator('.browser-address').fill(fixtureUrl + '/again')
    await page2.locator('.browser-address').press('Enter')
    await expect
      .poll(async () => (await guestUrls(liveApp(app))).some((u) => u.startsWith(fixtureUrl)), {
        timeout: 15_000,
      })
      .toBe(true)
    const cookie = await liveApp(app).evaluate(async ({ session }) => {
      const ses = session.fromPartition('persist:openpi-browser')
      const cookies = await ses.cookies.get({ name: 'openpi-e2e-cookie' })
      return cookies[0]?.value ?? null
    })
    expect(cookie).toBe('alive')
  } finally {
    await app?.close().catch(() => {})
    server.close()
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
