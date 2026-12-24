import path from 'node:path'
import { expect, test } from '@playwright/test'
import { attachRuntimeTripwire, pairAndOpenWorkspace, startE2eDaemon } from './daemonE2eHarness'

test('pairs full src/ Web UI against coca-daemon in Chromium with clean CSP, workspace pick, settings gating, and unpair', async ({
  page,
}) => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real openpi-daemon + Chromium)'
  )

  test.setTimeout(60_000)
  const fixture = await startE2eDaemon('http://127.0.0.1:1/v1')
  try {
    const tripwire = attachRuntimeTripwire(page, 'daemon-web')
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`${fixture.endpoint}/`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { name: 'Connect to Coca Daemon' })).toBeVisible({
      timeout: 15_000,
    })
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
      'crossorigin',
      'use-credentials'
    )
    const manifestStatus = await page.evaluate(
      async () => (await fetch('/manifest.webmanifest', { credentials: 'include' })).status
    )
    const faviconStatus = await page.evaluate(async () => (await fetch('/favicon.svg')).status)
    expect(manifestStatus).toBe(200)
    expect(faviconStatus).toBe(200)

    await pairAndOpenWorkspace(
      page,
      fixture.endpoint,
      fixture.pairCode,
      path.basename(fixture.workspace),
      {
        skipGoto: true,
        onWelcome: async (p) => {
          await expect(p.getByText(/v[\d.]+ · daemon/)).toBeVisible()
          expect(
            await p.evaluate(() => localStorage.getItem('openpi:web:deviceToken'))
          ).toBeTruthy()
        },
      }
    )
    tripwire.setAllow401(false)

    const settingsBtn = page.getByRole('button', { name: 'Settings' })
    await expect(settingsBtn).toBeVisible({ timeout: 15_000 })
    await settingsBtn.click()
    const settingsDialog = page.getByRole('dialog', { name: 'Coca Settings' })
    await expect(settingsDialog).toBeVisible({ timeout: 10_000 })
    await settingsDialog.getByRole('button', { name: 'Remote & Network' }).click()
    await expect(
      settingsDialog.getByRole('heading', { name: 'Paired Devices', exact: true })
    ).toBeVisible()
    await expect(settingsDialog.getByText('Remote monitoring')).toHaveCount(0)
    await expect(settingsDialog.getByText('Network Proxy')).toHaveCount(0)
    await settingsDialog.getByRole('button', { name: 'General' }).click()
    await expect(settingsDialog.getByRole('heading', { name: 'Updates', exact: true })).toHaveCount(
      0
    )
    await expect(settingsDialog.getByText('Daemon Connection')).toBeVisible()

    await settingsDialog.getByRole('button', { name: 'Sign out / Unpair' }).click()
    await expect(page.getByRole('heading', { name: 'Connect to Coca Daemon' })).toBeVisible({
      timeout: 10_000,
    })
    expect(await page.evaluate(() => localStorage.getItem('openpi:web:deviceToken'))).toBeNull()
    expect(await page.evaluate(() => sessionStorage.getItem('openpi:web:activeSession'))).toBeNull()

    await tripwire.check()
  } finally {
    await fixture.cleanup()
  }
})
