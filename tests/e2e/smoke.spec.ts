import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

test('launches the real app with a sandboxed renderer and preload bridge', async () => {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-e2e-'))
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
    args: ['.', `--user-data-dir=${path.join(profileDir, 'user-data')}`],
    env: {
      ...inheritedEnv,
      HOME: path.join(profileDir, 'home'),
      USERPROFILE: path.join(profileDir, 'home'),
      OPENPI_DISABLE_AUTO_UPDATE: '1',
      PI_OFFLINE: '1',
      PI_SKIP_VERSION_CHECK: '1',
    },
  })

  try {
    const page = await app.firstWindow()
    await expect(page).toHaveTitle(/OpenPi/)
    await expect(page.locator('#root')).toBeAttached()
    await expect(page.locator('#root')).not.toBeEmpty()

    const rendererGlobals = await page.evaluate(() => ({
      hasBridge: typeof window.openpi === 'object',
      // eslint-disable-next-line anti-slop/no-reflect-get -- the test probes for leaked untyped Node globals at the sandbox boundary
      hasNodeRequire: typeof Reflect.get(window, 'require') === 'function',
      // eslint-disable-next-line anti-slop/no-reflect-get -- same untyped-global probe as above
      hasNodeProcess: typeof Reflect.get(window, 'process') === 'object',
    }))
    expect(rendererGlobals).toEqual({
      hasBridge: true,
      hasNodeRequire: false,
      hasNodeProcess: false,
    })

    const webPreferences = await app.evaluate(({ BrowserWindow }) => {
      const webContents = BrowserWindow.getAllWindows()[0]?.webContents
      const getPreferences = webContents
        ? // eslint-disable-next-line anti-slop/no-reflect-get -- getLastWebPreferences is a private Electron API; the assertion depends on reading it dynamically
          Reflect.get(webContents, 'getLastWebPreferences')
        : undefined
      return typeof getPreferences === 'function' ? getPreferences.call(webContents) : null
    })
    expect(webPreferences).toMatchObject({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    })

    // A custom provider added without a key shows up in the model list (merged
    // from keylessProvider — same launch; nothing is sent to the provider).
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
  } finally {
    await app.close()
    fs.rmSync(profileDir, { recursive: true, force: true })
  }
})
