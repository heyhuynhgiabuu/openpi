import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type _electron as ElectronApi, type Page } from '@playwright/test'
import { launchOpenPiForE2e, openSandboxedPwaWindow } from './helpers/remotePwaActions'
import {
  attachRuntimeTripwire,
  buildCleanE2eEnv,
  seedRemotePwaAgentConfig,
} from './helpers/remotePwaStub'

interface StartedDaemon {
  endpoint: string
  pairCode: string
}

function waitForDaemon(child: ChildProcess): Promise<StartedDaemon> {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let endpoint: string | null = null
    let pairCode: string | null = null
    const timer = setTimeout(() => {
      reject(new Error(`Daemon startup timed out.\nstdout: ${stdout}\nstderr: ${stderr}`))
    }, 15_000)
    const onData = (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      for (const line of stdout.split('\n')) {
        if (!line.trim().startsWith('{')) continue
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>
          if (parsed.event === 'listening' && typeof parsed.endpoint === 'string') {
            endpoint = parsed.endpoint
          }
          if (parsed.event === 'pairing_code' && typeof parsed.code === 'string') {
            pairCode = parsed.code
          }
          if (endpoint && pairCode) {
            clearTimeout(timer)
            child.stdout?.off('data', onData)
            resolve({ endpoint, pairCode })
            return
          }
        } catch {
          // Wait for complete JSON line.
        }
      }
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`Daemon exited early (${code}).\nstderr: ${stderr}`))
    })
  })
}

async function stopDaemon(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null) return
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  child.kill('SIGTERM')
  const timer = setTimeout(() => {
    if (child.exitCode === null) child.kill('SIGKILL')
  }, 5_000)
  await exited
  clearTimeout(timer)
}

test('pairs full src/ Web UI against openpi-daemon with clean CSP, workspace pick, settings gating, and unpair', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real openpi-daemon + sandboxed Chromium Web UI)'
  )

  test.setTimeout(60_000)
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-web-e2e-')))
  const dataDir = path.join(root, 'data')
  const homeDir = path.join(root, 'home')
  const userDataDir = path.join(root, 'user-data')
  const workspace = path.join(root, 'demo-repo')
  const keyFile = path.join(dataDir, 'master.key')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(homeDir, { recursive: true })
  fs.mkdirSync(workspace, { recursive: true })
  seedRemotePwaAgentConfig(path.join(homeDir, '.pi', 'agent'), 'http://127.0.0.1:1/v1')
  fs.writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 })
  fs.chmodSync(keyFile, 0o600)

  const daemonEnv = buildCleanE2eEnv({
    HOME: homeDir,
    USERPROFILE: homeDir,
    OPENPI_DATA_DIR: dataDir,
    OPENPI_KEY_FILE: keyFile,
    OPENPI_E2E_STUB_KEY: 'e2e-web-stub',
  })

  let daemon: ChildProcess | undefined
  let app: Awaited<ReturnType<typeof ElectronApi.launch>> | undefined
  let webPage: Page | undefined

  try {
    execFileSync(
      process.execPath,
      ['out/daemon/index.js', 'workspace', 'add', workspace, '--data-dir', dataDir],
      { env: daemonEnv, stdio: 'pipe' }
    )

    daemon = spawn(
      process.execPath,
      [
        'out/daemon/index.js',
        '--data-dir',
        dataDir,
        '--port',
        '0',
        '--control-enabled',
        '--print-pair-code',
      ],
      { env: daemonEnv, stdio: ['ignore', 'pipe', 'pipe'] }
    )
    const started = await waitForDaemon(daemon)

    app = await launchOpenPiForE2e(userDataDir, homeDir, {})
    webPage = await openSandboxedPwaWindow(app, `${started.endpoint}/`)
    const checkErrors = attachRuntimeTripwire(webPage, 'daemon-web')
    await webPage.setViewportSize({ width: 1280, height: 800 })

    // 1. Pairing gate renders and accepts the startup 6-digit code.
    await expect(webPage.getByRole('heading', { name: 'Connect to OpenPi Daemon' })).toBeVisible({
      timeout: 15_000,
    })
    await webPage.getByPlaceholder('000000').fill(started.pairCode)
    await webPage.getByRole('button', { name: 'Pair device' }).click()

    // 2. Full workbench boots on the welcome screen with device token saved.
    const openWsBtn = webPage.getByRole('button', { name: 'Open workspace' })
    await expect(openWsBtn).toBeVisible({ timeout: 20_000 })
    await expect(webPage.getByText(/v[\d.]+ · daemon/)).toBeVisible()
    expect(
      await webPage.evaluate(() => localStorage.getItem('openpi:web:deviceToken'))
    ).toBeTruthy()

    // 3. Clicking Open workspace opens the registered picker, starts a durable session, and persists activeSession.
    await openWsBtn.click()
    const wsDialog = webPage.getByRole('dialog', { name: 'Open registered workspace' })
    await expect(wsDialog).toBeVisible({ timeout: 10_000 })
    await wsDialog.getByRole('button', { name: new RegExp(path.basename(workspace)) }).click()
    await expect
      .poll(() => webPage?.evaluate(() => sessionStorage.getItem('openpi:web:activeSession')))
      .toMatch(/^durable:\/\/[1-9]\d*$/)

    // 4. Settings hides desktop-only sections and Sign out / Unpair clears both storages.
    const settingsBtn = webPage.getByRole('button', { name: 'Settings' })
    await expect(settingsBtn).toBeVisible({ timeout: 15_000 })
    await settingsBtn.click()
    const settingsDialog = webPage.getByRole('dialog', { name: 'OpenPi Settings' })
    await expect(settingsDialog).toBeVisible({ timeout: 10_000 })
    await expect(settingsDialog.getByText('Remote & Network')).toHaveCount(0)
    await expect(settingsDialog.getByRole('heading', { name: 'Updates', exact: true })).toHaveCount(
      0
    )
    await expect(settingsDialog.getByText('Daemon Connection')).toBeVisible()

    await settingsDialog.getByRole('button', { name: 'Sign out / Unpair' }).click()
    await expect(webPage.getByRole('heading', { name: 'Connect to OpenPi Daemon' })).toBeVisible({
      timeout: 10_000,
    })
    expect(await webPage.evaluate(() => localStorage.getItem('openpi:web:deviceToken'))).toBeNull()
    expect(
      await webPage.evaluate(() => sessionStorage.getItem('openpi:web:activeSession'))
    ).toBeNull()

    await checkErrors()
  } finally {
    await webPage?.close().catch(() => undefined)
    await app?.close().catch(() => undefined)
    await stopDaemon(daemon)
    fs.rmSync(root, { recursive: true, force: true })
  }
})
