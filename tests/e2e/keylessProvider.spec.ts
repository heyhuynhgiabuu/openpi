import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

/**
 * A custom provider added from the form with no API key and no headers (a local Ollama or LM Studio
 * server) must show up in the model list. Drives the real IPC: add, the host's provider reload,
 * then `getModels`. Nothing is sent to the provider.
 */
test('a custom provider added without a key shows up in the model list', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives the real Electron provider IPC)'
  )
  test.setTimeout(90_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-keyless-e2e-'))
  const home = path.join(profile, 'home')
  fs.mkdirSync(home, { recursive: true })
  const screenshotDir = process.env.OPENPI_E2E_SCREENSHOT_DIR?.trim() || null
  // Signed out, so the only available models are the keyless provider's.
  const credentialVar = /(_API_KEY|_TOKEN|_SECRET|^AWS_|^GOOGLE_|^AZURE_)/
  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        entry[0] !== 'PI_CODING_AGENT_DIR' &&
        !credentialVar.test(entry[0])
    )
  )

  const app = await electron.launch({
    args: ['.', `--user-data-dir=${path.join(profile, 'user-data')}`],
    env: {
      ...inheritedEnv,
      HOME: home,
      USERPROFILE: home,
      OPENPI_DISABLE_AUTO_UPDATE: '1',
      PI_OFFLINE: '1',
      PI_SKIP_VERSION_CHECK: '1',
    },
  })
  try {
    const page = await app.firstWindow()
    await expect(page.locator('#root')).not.toBeEmpty()
    await page.evaluate(() =>
      window.openpi.addCustomProvider({
        id: 'e2e-ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: [{ id: 'qwen2.5-coder:7b' }],
      })
    )
    // The add handler queues the provider reload, so poll the model list.
    await expect
      .poll(
        async () =>
          page.evaluate(async () =>
            (await window.openpi.getModels()).map((m) => `${m.provider}/${m.id}`)
          ),
        { timeout: 15_000 }
      )
      .toContain('e2e-ollama/qwen2.5-coder:7b')
    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true })
      await page.screenshot({ path: path.join(screenshotDir, 'keyless-provider.png') })
    }
  } finally {
    await app.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
  }
})
