import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import {
  guestUrls,
  liveApp,
  openBrowserTab,
  serveFixture,
  serveFrame,
  type ElectronApp,
} from './helpers/browserFixture'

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
  const { server: frameServer, url: frameUrl } = await serveFrame()
  const { server, url: fixtureUrl } = await serveFixture(frameUrl)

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
    // Move the window away from the screen origin: view bounds are
    // window-relative, so a screen-coordinates clamp must fail this test.
    await liveApp(app).evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setPosition(400, 300)
    })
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

    // View bounds match the placeholder's window-relative rect (±1px).
    const placeholderRect = await page.locator('[data-browser-viewport]').boundingBox()
    expect(placeholderRect).not.toBeNull()
    const viewBounds = await liveApp(app).evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      const view = win?.contentView.children.find((v) => 'webContents' in v)
      return view?.getBounds() ?? null
    })
    expect(viewBounds).not.toBeNull()
    if (placeholderRect && viewBounds) {
      expect(Math.abs(viewBounds.x - placeholderRect.x)).toBeLessThanOrEqual(1)
      expect(Math.abs(viewBounds.y - placeholderRect.y)).toBeLessThanOrEqual(1)
      expect(Math.abs(viewBounds.width - placeholderRect.width)).toBeLessThanOrEqual(1)
      expect(Math.abs(viewBounds.height - placeholderRect.height)).toBeLessThanOrEqual(1)
    }

    // The cross-origin fixture iframe tried to window.open: the opener's
    // origin differs from the page, so the fold is denied and the view is
    // still on the fixture page.
    await page.waitForTimeout(1_000)
    const afterIframe = await guestUrls(liveApp(app))
    expect(afterIframe.some((u) => u === `${frameUrl}/second`)).toBe(false)
    expect(afterIframe.some((u) => u.startsWith(fixtureUrl))).toBe(true)

    // DevTools still works: the front-end runs in the same partition but is
    // not a guarded guest, so its devtools: requests pass the allow-list.
    await page.locator('button[aria-label="DevTools"]').click()
    const devToolsState = await liveApp(app).evaluate(async ({ webContents }, prefix) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith(prefix))
      if (!guest) return 'no-guest'
      for (let i = 0; i < 100; i++) {
        const dtUrl = guest.devToolsWebContents?.getURL() ?? ''
        if (guest.isDevToolsOpened() && dtUrl.startsWith('devtools://')) {
          return { opened: true, dtUrl, crashed: guest.devToolsWebContents?.isCrashed() ?? true }
        }
        await new Promise((r) => setTimeout(r, 100))
      }
      return {
        opened: guest.isDevToolsOpened(),
        dtUrl: guest.devToolsWebContents?.getURL() ?? '',
        crashed: guest.devToolsWebContents?.isCrashed() ?? false,
      }
    }, fixtureUrl)
    if (typeof devToolsState === 'string') throw new Error(devToolsState)
    expect(devToolsState.opened).toBe(true)
    expect(devToolsState.dtUrl.startsWith('devtools://')).toBe(true)
    expect(devToolsState.crashed).toBe(false)
    await page.locator('button[aria-label="DevTools"]').click()

    // A subresource to a non-allowlisted scheme is cancelled by webRequest.
    const blockedResource = await liveApp(app).evaluate(async ({ webContents }, prefix) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith(prefix))
      if (!guest) return 'no-guest'
      for (let i = 0; i < 50; i++) {
        const flag = await guest.executeJavaScript('window.__blockedResource')
        if (flag === 1) return 1
        await new Promise((r) => setTimeout(r, 100))
      }
      return 'never'
    }, fixtureUrl)
    expect(blockedResource).toBe(1)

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
      await guest?.executeJavaScript(`window.open('${prefix}/second')`)
    }, fixtureUrl)
    await page.waitForTimeout(500)
    expect((await guestUrls(liveApp(app))).length).toBe(countBefore)
    await expect
      .poll(async () => (await guestUrls(liveApp(app))).some((u) => u.endsWith('/second')), {
        timeout: 15_000,
      })
      .toBe(true)

    // The folded navigation updated the address bar once it lost focus.
    await page.locator('.browser-address').blur()
    await expect(page.locator('.browser-address')).toHaveValue(`${fixtureUrl}/second`)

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

    // Reloading the main renderer destroys the guest view (the new renderer
    // has no Browser tab to hide it).
    await liveApp(app).evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.reload()
    })
    await expect
      .poll(
        async () =>
          liveApp(app).evaluate(
            ({ BrowserWindow }) =>
              BrowserWindow.getAllWindows()[0]?.contentView.children.length ?? -1
          ),
        { timeout: 15_000 }
      )
      .toBe(0)

    // Set the session cookie via its dedicated path (nothing else sets it).
    await page.waitForSelector('textarea', { timeout: 60_000 })
    await openBrowserTab(page)
    await page.locator('.browser-address').fill(`${fixtureUrl}/set-cookie`)
    await page.locator('.browser-address').press('Enter')
    await expect
      .poll(async () => (await guestUrls(liveApp(app))).some((u) => u.endsWith('/set-cookie')), {
        timeout: 15_000,
      })
      .toBe(true)

    // Sanity: the cookie exists in the in-memory session right away.
    const cookieNow = await liveApp(app).evaluate(async ({ session }) => {
      const ses = session.fromPartition('persist:openpi-browser')
      const cookies = await ses.cookies.get({ name: 'openpi-e2e-cookie' })
      // The persistent store flushes lazily — force it so the relaunch check
      // below exercises disk persistence, not just the in-memory session.
      await ses.cookies.flushStore()
      return cookies[0]?.value ?? null
    })
    expect(cookieNow).toBe('alive')

    // Cookie persists across relaunch with the same user-data-dir.
    await app.close()
    app = undefined
    app = await launch()
    await app.firstWindow()
    // Read the persisted cookie straight from the partition before the guest
    // ever navigates — the fixture only sets it on /set-cookie.
    const cookie = await liveApp(app).evaluate(async ({ session }) => {
      const ses = session.fromPartition('persist:openpi-browser')
      const cookies = await ses.cookies.get({ name: 'openpi-e2e-cookie' })
      return cookies[0]?.value ?? null
    })
    expect(cookie).toBe('alive')
  } finally {
    await app?.close().catch(() => {})
    server.close()
    frameServer.close()
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
