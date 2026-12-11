import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, type Page, test } from '@playwright/test'

/** Session file of the next SESSION_READY that carries one, after running `trigger`. */
function readyAfter(page: Page, trigger: () => Promise<void>): Promise<string | null> {
  return Promise.all([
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
}

async function cwdOf(page: Page): Promise<string> {
  const result = await page.evaluate(() => window.openpi.bash('node -p "process.cwd()"', true))
  return result.output.trim()
}

test('reload and session switches keep the session attached and usable', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron reload and attach)'
  )
  test.setTimeout(120_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-reload-e2e-'))
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-reload-ws-')))
  const home = path.join(profile, 'home')
  fs.mkdirSync(home, { recursive: true })
  const { PI_CODING_AGENT_DIR: _agentDir, ...inheritedEnv } = process.env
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
    await expect(page.locator('#root')).not.toBeEmpty()
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, workspace)
    await page.evaluate(async () => {
      await window.openpi.pickWorkspace()
    })

    const first = await readyAfter(page, () =>
      page.evaluate((ws) => window.openpi.newSession(ws, 'local'), workspace)
    )
    expect(first).toMatch(/^durable:\/\//)
    expect(await cwdOf(page)).toBe(workspace)

    // Reload re-attaches the same conversation.
    const reloaded = await readyAfter(page, () =>
      page.evaluate(() => window.openpi.reloadSession())
    )
    expect(reloaded).toBe(first)
    expect(await cwdOf(page)).toBe(workspace)

    // Switching to a second session and back attaches each in turn.
    const second = await readyAfter(page, () =>
      page.evaluate((ws) => window.openpi.newSession(ws, 'local'), workspace)
    )
    expect(second).not.toBe(first)
    const back = await readyAfter(page, () =>
      page.evaluate((file) => window.openpi.openSession({ path: file }), first ?? '')
    )
    expect(back).toBe(first)
    expect(await cwdOf(page)).toBe(workspace)
    await expect(page.locator('textarea').first()).toBeVisible()
  } finally {
    await app?.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
