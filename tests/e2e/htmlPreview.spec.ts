import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

/**
 * Real Electron security + UX E2E verification for Sandboxed HTML Preview:
 * - Starts an ephemeral 127.0.0.1:0 HTTP trap server and asserts 0 requests arrive.
 * - Verifies inline <script> interactivity works inside openpi-preview://<uuid>/.
 * - Verifies window.openpi is undefined, parent.document/localStorage/window.open/
 *   fetch/<img>/localfile:///WebSocket/<a href> self-navigation are all blocked.
 * - Verifies Raw mode mounts CM6, Split mode live-updates, and Cmd/Ctrl+F switches to Raw.
 */

function buildFixtureHtml(trapBaseUrl: string, wsUrl: string): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      body { font-family: system-ui, sans-serif; padding: 16px; color: #111; }
      button { padding: 6px 12px; cursor: pointer; }
      pre { background: #f3f4f6; padding: 8px; border-radius: 6px; }
    </style>
  </head>
  <body>
    <h1 id="title">Sandboxed HTML Demo</h1>
    <button id="inc" type="button">Clicks: 0</button>
    <a id="escape-link" href="${trapBaseUrl}/nav-escape">Escape Link</a>
    <img id="trap-img" src="${trapBaseUrl}/img-leak.png" alt="blocked" />
    <img id="local-img" src="localfile:///?path=%2Fetc%2Fhosts" alt="blocked-local" />
    <pre id="audit">pending</pre>
    <script>
      let clicks = 0
      const btn = document.getElementById('inc')
      btn.addEventListener('click', () => {
        clicks++
        btn.textContent = 'Clicks: ' + clicks
      })

      const results = {
        hasOpenpi: typeof window.openpi !== 'undefined',
        parentBlocked: false,
        storageBlocked: false,
        popupBlocked: false,
        fetchBlocked: false,
        wsBlocked: false,
      }

      try {
        void window.parent.document.title
      } catch {
        results.parentBlocked = true
      }

      try {
        window.localStorage.setItem('k', 'v')
      } catch {
        results.storageBlocked = true
      }

      try {
        const w = window.open('${trapBaseUrl}/popup')
        results.popupBlocked = w === null
      } catch {
        results.popupBlocked = true
      }

      const wsCheck = new Promise((resolve) => {
        try {
          const ws = new WebSocket('${wsUrl}')
          ws.onopen = () => {
            results.wsBlocked = false
            ws.close()
            resolve()
          }
          ws.onerror = () => {
            results.wsBlocked = true
            resolve()
          }
        } catch {
          results.wsBlocked = true
          resolve()
        }
      })

      const fetchCheck = fetch('${trapBaseUrl}/fetch-leak')
        .then(() => { results.fetchBlocked = false })
        .catch(() => { results.fetchBlocked = true })

      Promise.all([wsCheck, fetchCheck]).finally(() => {
        document.getElementById('audit').textContent = JSON.stringify(results)
      })
    </script>
  </body>
</html>
`
}

function initHtmlWorkspace(html: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-html-ws-')))
  fs.writeFileSync(path.join(dir, 'demo.html'), html)
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'html-e2e@openpi.test'], {
    cwd: dir,
    stdio: 'ignore',
  })
  execFileSync('git', ['config', 'user.name', 'OpenPi HTML E2E'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['add', 'demo.html'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'chore: seed html preview fixture'], {
    cwd: dir,
    stdio: 'ignore',
  })
  return dir
}

test('sandboxed HTML preview isolates network/navigation/DOM while enabling inline scripts and split editing', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron HTML preview)'
  )

  test.setTimeout(120_000)

  const trapHits: string[] = []
  const trapServer = http.createServer((req, res) => {
    trapHits.push(`${req.method ?? 'GET'} ${req.url ?? '/'}`)
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end('LEAKED')
  })
  await new Promise<void>((resolve) => trapServer.listen(0, '127.0.0.1', () => resolve()))
  const address = trapServer.address()
  if (!address || typeof address === 'string') throw new Error('Trap server failed to bind')
  const trapBaseUrl = `http://127.0.0.1:${address.port}`
  const wsUrl = `ws://127.0.0.1:${address.port}/ws-leak`

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-html-e2e-'))
  const workspace = initHtmlWorkspace(buildFixtureHtml(trapBaseUrl, wsUrl))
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

    // Open Files rail and select demo.html
    await page.locator('.rp-overview-item', { hasText: 'Files' }).click()
    const demoRow = page
      .locator('.side-panel-file-rail', { hasText: 'demo.html' })
      .getByText('demo.html')
    await expect(demoRow.first()).toBeVisible({ timeout: 15_000 })
    await demoRow.first().click()

    // Verify sandboxed preview bar and iframe attributes
    await expect(page.locator('.fv-html-bar')).toContainText('Sandboxed preview · Network blocked')
    const iframe = page.locator('iframe.fv-html-iframe')
    await expect(iframe).toBeVisible({ timeout: 15_000 })
    await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts')
    const src = await iframe.getAttribute('src')
    expect(src).toMatch(/^openpi-preview:\/\/[0-9a-f-]+\/$/)

    // Verify inline script interactivity + security audit inside iframe
    const frame = page.frameLocator('iframe.fv-html-iframe')
    await expect(frame.locator('#title')).toHaveText('Sandboxed HTML Demo')
    await frame.locator('#inc').click()
    await expect(frame.locator('#inc')).toHaveText('Clicks: 1')

    await expect(frame.locator('#audit')).not.toHaveText('pending', { timeout: 10_000 })
    const auditText = await frame.locator('#audit').textContent()
    const audit = JSON.parse(auditText ?? '{}') as Record<string, boolean>
    expect(audit).toEqual({
      hasOpenpi: false,
      parentBlocked: true,
      storageBlocked: true,
      popupBlocked: true,
      fetchBlocked: true,
      wsBlocked: true,
    })

    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'html-preview-mode.png') })
    }

    // Attempt <a href> self-navigation out of the sandboxed iframe: must never hit trap server
    await frame.locator('#escape-link').click()
    await page.waitForTimeout(400)
    expect(trapHits).toEqual([])
    const childFrames = page.frames().filter((f) => f !== page.mainFrame())
    for (const child of childFrames) {
      expect(child.url().startsWith(trapBaseUrl)).toBe(false)
    }

    // Reload button restores the preview cleanly
    await page.locator('button[aria-label="Reload HTML preview"]').click()
    await expect(frame.locator('#title')).toHaveText('Sandboxed HTML Demo', { timeout: 10_000 })

    // Verify Cmd/Ctrl+F keyboard shortcut switches Preview -> Raw and opens find bar + CM6
    await page.locator('.fv-html-reload-btn').focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f')
    await expect(page.locator('.cm-editor')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.fv-find-bar')).toBeVisible()

    // Switch back to Preview, focus inside the sandboxed iframe, and trigger Edit -> Find (CmdOrCtrl+F) accelerator
    await page.keyboard.press('Escape')
    await page.locator('.fv-mode-switch button[role="tab"]', { hasText: 'Preview' }).click()
    await expect(frame.locator('#inc')).toBeVisible({ timeout: 10_000 })
    await frame.locator('#inc').focus()
    await app.evaluate(({ Menu, BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      const edit = Menu.getApplicationMenu()?.items.find((i) => i.label === 'Edit')
      const findItem = edit?.submenu?.items.find((i) => i.label === 'Find')
      if (!win || !findItem) throw new Error('Expected Edit -> Find menu item')
      findItem.click(findItem, win, {
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        metaKey: true,
        triggeredByAccelerator: true,
      })
    })
    await expect(page.locator('.cm-editor')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.fv-find-bar')).toBeVisible()

    // Switch to Split mode and edit HTML live
    await page.locator('button[title="Open side-by-side split"]').click()
    await expect(page.locator('.fv-split-wrap')).toBeVisible()
    await expect(page.locator('.fv-split-preview iframe.fv-html-iframe')).toBeVisible()

    // Edit content inside CM6 and confirm debounced live update
    await page.locator('.cm-content').click()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
    await page.keyboard.type(
      '<!doctype html><html><body><h1 id="live">Live Updated</h1></body></html>'
    )
    const splitFrame = page.frameLocator('.fv-split-preview iframe.fv-html-iframe')
    await expect(splitFrame.locator('#live')).toHaveText('Live Updated', { timeout: 10_000 })

    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'html-split-mode.png') })
    }

    // Zero network requests must have reached the local trap server
    expect(trapHits).toEqual([])
  } finally {
    if (app) await app.close().catch(() => {})
    await new Promise<void>((resolve) => trapServer.close(() => resolve()))
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
