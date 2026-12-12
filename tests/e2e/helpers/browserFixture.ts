/**
 * browserFixture.ts — shared fixtures for the Browser tab e2e: two local
 * origins (page + cross-origin frame), guest URL inspection, tab opening.
 */
import http from 'node:http'
import { _electron as electron, expect, type Page } from '@playwright/test'

export type ElectronApp = Awaited<ReturnType<typeof electron.launch>>

export function serveFixture(frameOrigin: string): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    if (req.url === '/second') {
      res.setHeader('Set-Cookie', 'openpi-e2e-second=1; Path=/')
      res.end('<!doctype html><html><body><h1>SECOND_PAGE</h1></body></html>')
      return
    }
    if (req.url === '/set-cookie') {
      res.setHeader('Set-Cookie', 'openpi-e2e-cookie=alive; Path=/; Max-Age=86400')
      res.end('<!doctype html><html><body><h1>COOKIE_SET</h1></body></html>')
      return
    }
    res.end(`<!doctype html><html><body>
<h1 id="marker">OPENPI_BROWSER_FIXTURE</h1>
<iframe src="${frameOrigin}/frame"></iframe>
<img src="localfile:///?path=/etc/hosts"
     onerror="window.__blockedResource=1" onload="window.__blockedResource=0">
<script>
  window.__popup = window.open('about:blank')
</script></body></html>`)
  })
  return listen(server)
}

// A second origin: the iframe lives here so its window.open is cross-origin.
export function serveFrame(): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    const origin = `http://${req.headers.host ?? '127.0.0.1'}`
    if (req.url === '/frame') {
      res.end(`<!doctype html><html><body><script>
        window.__popup = window.open('${origin}/second')
      </script></body></html>`)
      return
    }
    res.end('<!doctype html><html><body><h1>FRAME_SECOND</h1></body></html>')
  })
  return listen(server)
}

function listen(server: http.Server): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      resolve({ server, url: `http://127.0.0.1:${port}` })
    })
  })
}

export async function guestUrls(app: ElectronApp): Promise<string[]> {
  return app.evaluate(({ webContents }) => webContents.getAllWebContents().map((wc) => wc.getURL()))
}

/** Narrowed accessor — the test only calls this while `app` is live. */
export function liveApp(app: ElectronApp | undefined): ElectronApp {
  if (!app) throw new Error('Electron app not running')
  return app
}

export async function openBrowserTab(page: Page) {
  // Workbench must be live first (composer present, Files rail rendered).
  await expect(page.locator('textarea').first()).toBeVisible({ timeout: 60_000 })
  // The "+" button lives in the preview tab bar, which mounts once the Files
  // surface is open — open it, then use "+" → Browser.
  await page.locator('.rp-overview-item', { hasText: 'Files' }).click()
  await page.locator('.ftb-search').click()
  await page.locator('.new-tab-launcher').getByText('Browser', { exact: true }).click()
  await expect(page.locator('.browser-address')).toBeVisible({ timeout: 15_000 })
}
