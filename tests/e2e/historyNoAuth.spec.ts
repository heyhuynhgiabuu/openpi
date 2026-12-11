import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, type Page, test } from '@playwright/test'

test('a stored session reopens after signing out', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives the real Electron session reopen)'
  )
  test.setTimeout(120_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-noauth-e2e-'))
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-noauth-ws-')))
  const home = path.join(profile, 'home')
  fs.mkdirSync(home, { recursive: true })
  const screenshotDir = process.env.OPENPI_E2E_SCREENSHOT_DIR?.trim() || null
  // Signed out means no provider credential anywhere: drop every key/token-like variable.
  const credentialVar = /(_API_KEY|_TOKEN|_SECRET|^AWS_|^GOOGLE_|^AZURE_)/
  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        entry[0] !== 'PI_CODING_AGENT_DIR' &&
        !credentialVar.test(entry[0])
    )
  )
  const launch = (env: Record<string, string>) =>
    electron.launch({
      args: ['.', `--user-data-dir=${path.join(profile, 'user-data')}`],
      env: {
        ...inheritedEnv,
        HOME: home,
        USERPROFILE: home,
        OPENPI_DISABLE_AUTO_UPDATE: '1',
        PI_OFFLINE: '1',
        PI_SKIP_VERSION_CHECK: '1',
        ...env,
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

  let app: Awaited<ReturnType<typeof launch>> | undefined
  try {
    // Signed in (a dummy key is enough to create a conversation; nothing is sent offline).
    app = await launch({ ANTHROPIC_API_KEY: 'openpi-e2e-unused' })
    let page = await app.firstWindow()
    await expect(page.locator('#root')).not.toBeEmpty()
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, workspace)
    await page.evaluate(async () => {
      await window.openpi.pickWorkspace()
    })
    const sessionFile = await readyFor(page, () =>
      page.evaluate((ws) => window.openpi.newSession(ws, 'local'), workspace)
    )
    expect(sessionFile).toMatch(/^durable:\/\//)
    await app.close()
    app = undefined

    // Signed out: no provider key anywhere in the environment or the isolated HOME.
    app = await launch({})
    page = await app.firstWindow()
    await expect(page.locator('#root')).not.toBeEmpty()
    // Collect SESSION_ERROR messages in the page; a signed-out reopen used to fail with one.
    await page.evaluate(() => {
      window.openpi.onSessionError((error) => {
        const root = document.documentElement
        root.dataset.e2eSessionErrors = `${root.dataset.e2eSessionErrors ?? ''}${error.message}\n`
      })
    })
    const reopened = await readyFor(page, () =>
      page.evaluate((file) => window.openpi.openSession({ path: file }), sessionFile ?? '')
    )
    expect(reopened).toBe(sessionFile)
    await expect(page.locator('textarea').first()).toBeVisible({ timeout: 30_000 })
    const errors = await page.evaluate(
      () => document.documentElement.dataset.e2eSessionErrors ?? ''
    )
    expect(errors).toBe('')
    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true })
      await page.screenshot({ path: path.join(screenshotDir, 'reopened-signed-out.png') })
    }
  } finally {
    await app?.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
