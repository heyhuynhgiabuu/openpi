import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { pinnedHttpRequest } from '../../electron/services/webHttp'
import {
  readWebToolsDb,
  seedWebToolsAgentConfig,
  startWebToolsOpenAiStub,
} from './helpers/webToolsOpenAiStub'
import {
  buildCleanWebToolsEnv,
  startLocalSearxngStub,
  startTlsConnectProxyAndTarget,
} from './helpers/webToolsStubServer'

const GATE_WITNESS_TYPE = 'gate-body-completed'
const GATE_WITNESS = 'web-tools-e2e'
const PROXY_WITNESS = 'web-tools-proxy-e2e'
const SEARX_SECRET = 'e2e-searx-secret-999'

function attachRuntimeTripwire(page: Page) {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  return async () => {
    if (pageErrors.length > 0 || consoleErrors.length > 0) {
      await test.info().attach('runtime-errors.json', {
        body: JSON.stringify({ pageErrors, consoleErrors }, null, 2),
        contentType: 'application/json',
      })
    }
    expect(pageErrors, 'Uncaught page errors').toEqual([])
    expect(consoleErrors, 'Unexpected console.error messages').toEqual([])
  }
}

function launchOpenPi(params: {
  userDataDir: string
  homeDir: string
  caPath: string
  proxyUrl: string
}) {
  const preloadArgs =
    process.platform === 'linux' && process.env.OPENPI_E2E_KEYRING === 'gnome'
      ? ['-r', path.resolve(import.meta.dirname, 'helpers/enableLinuxKeyring.cjs')]
      : []
  const storeArgs = process.platform === 'darwin' ? ['--use-mock-keychain'] : []
  return electron.launch({
    args: [...preloadArgs, '.', ...storeArgs, `--user-data-dir=${params.userDataDir}`],
    env: buildCleanWebToolsEnv({
      HOME: params.homeDir,
      USERPROFILE: params.homeDir,
      OPENPI_DISABLE_AUTO_UPDATE: '1',
      PI_SKIP_VERSION_CHECK: '1',
      OPENPI_E2E_STUB_KEY: 'e2e-web-stub',
      NODE_EXTRA_CA_CERTS: params.caPath,
      HTTPS_PROXY: params.proxyUrl,
      NO_PROXY: '127.0.0.1,localhost',
    }),
  })
}

async function assertLinuxKeyringBackend(app: Awaited<ReturnType<typeof electron.launch>>) {
  if (process.platform !== 'linux') return
  expect(
    await app.evaluate(({ safeStorage }) => safeStorage.getSelectedStorageBackend()),
    'Expected real Linux keyring backend'
  ).toBe('gnome_libsecret')
}

async function openWebToolsSection(page: Page) {
  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'OpenPi Settings' })
  await expect(dialog).toBeVisible({ timeout: 10_000 })
  await dialog.getByRole('button', { name: /Tools & MCP/ }).click()
  const section = dialog.getByRole('region', { name: 'Web tools' })
  await expect(section).toBeVisible({ timeout: 10_000 })
  return { dialog, section }
}

test('verifies HTTPS_PROXY TLS web_fetch, Electron 45 async safeStorage web_search, live reload, restart persistence, and 302 refusal', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron web tools + safeStorage)'
  )

  test.setTimeout(55_000)
  const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-web-e2e-')))
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-web-ws-')))
  const home = path.join(profile, 'home')
  const agentDir = path.join(home, '.pi', 'agent')
  const userDataDir = path.join(profile, 'user-data')
  const dbPath = path.join(userDataDir, 'openpi.sqlite')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  let proxy: Awaited<ReturnType<typeof startTlsConnectProxyAndTarget>> | undefined
  let searx: Awaited<ReturnType<typeof startLocalSearxngStub>> | undefined
  let stub: Awaited<ReturnType<typeof startWebToolsOpenAiStub>> | undefined

  try {
    proxy = await startTlsConnectProxyAndTarget(profile, 'docs.e2e.test')
    searx = await startLocalSearxngStub()
    stub = await startWebToolsOpenAiStub()
    seedWebToolsAgentConfig(agentDir, stub.baseUrl)

    app = await launchOpenPi({
      userDataDir,
      homeDir: home,
      caPath: proxy.caPath,
      proxyUrl: proxy.proxyUrl,
    })
    const page1 = await app.firstWindow()
    const checkErrors1 = attachRuntimeTripwire(page1)
    await assertLinuxKeyringBackend(app)
    await page1.setViewportSize({ width: 1280, height: 800 })
    await expect(page1.locator('#root')).not.toBeEmpty()
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, workspace)
    await page1.evaluate(() => window.openpi.pickWorkspace())
    const composer1 = page1.getByPlaceholder(/^Ask Pi about /)
    await expect(composer1).toBeVisible({ timeout: 25_000 })
    // 1. Baseline check: web_fetch Active, web_search Off, zero stored rows
    const { dialog: d1, section: s1 } = await openWebToolsSection(page1)
    await expect(s1.getByLabel('Web search provider')).toHaveValue('none')
    await expect(s1.getByText('Active')).toBeVisible()
    await expect(s1.getByText('Off')).toBeVisible()
    await expect(s1.getByRole('button', { name: 'Clear' })).toHaveCount(0)
    expect(readWebToolsDb(dbPath, 'searxng', 'docs.e2e.test').credCount).toBe(0)
    await d1.getByRole('button', { name: 'Close settings' }).click()
    await expect(d1).toBeHidden()
    // 2. Real HTTPS_PROXY + TLS web_fetch + parkAtGate + Always allow host
    await composer1.fill('FETCH_DOCS')
    await composer1.press('Enter')
    const gate = page1.getByRole('alertdialog')
    await expect(gate).toContainText('Allow the agent to fetch docs.e2e.test?', { timeout: 15_000 })
    expect(proxy.getTargetHits()).toBe(0)
    expect(stub.requests[0]?.toolNames).toContain('web_fetch')
    expect(stub.requests[0]?.toolNames).not.toContain('web_search')
    await gate.getByRole('button', { name: 'Always allow host' }).click()

    await expect(page1.locator('.message-list')).toContainText('FETCH_TLS_VERIFIED', {
      timeout: 20_000,
    })
    expect(proxy.connectAuthorities).toContain('docs.e2e.test:443')
    expect(proxy.getTargetHits()).toBe(1)
    const fetchReq = stub.requests.find(
      (r) => r.lastUserText.includes('FETCH_DOCS') && r.toolResultContentsAfterLastUser.length > 0
    )
    const fetchOutput = fetchReq?.toolResultContentsAfterLastUser.join('\n') ?? ''
    expect(fetchOutput).toContain('# TLS_DOCS_HEADING')
    expect(fetchOutput).toContain('<untrusted_web_content')
    expect(fetchOutput).not.toContain('window.evil')
    expect(readWebToolsDb(dbPath, 'searxng', 'docs.e2e.test').localAllowCount).toBe(1)
    // 3. Real Electron 45 async safeStorage save + live reloadWebTools + web_search
    const { dialog: d2, section: s2 } = await openWebToolsSection(page1)
    await s2.getByLabel('Web search provider').selectOption('searxng')
    await s2.getByLabel('SearXNG base URL').fill(searx.url)
    await s2.getByLabel('Web search API key').fill(SEARX_SECRET)
    await s2.getByRole('button', { name: 'Save' }).click()
    await expect(s2.getByRole('status')).toHaveText('Web search saved.')
    await expect(s2.getByText('Saved in OS keychain')).toBeVisible()
    await expect(s2.getByLabel('Web search API key')).toHaveValue('')
    const encPayload = readWebToolsDb(dbPath, 'searxng', 'docs.e2e.test').payload
    expect(encPayload).not.toBeNull()
    expect(Buffer.from(encPayload ?? []).length).toBeGreaterThan(0)
    expect(Buffer.from(encPayload ?? []).includes(Buffer.from(SEARX_SECRET))).toBe(false)
    await d2.getByRole('button', { name: 'Close settings' }).click()
    await expect(d2).toBeHidden()
    await composer1.fill('SEARCH_LIVE')
    await composer1.press('Enter')
    await expect(page1.locator('.message-list')).toContainText('SEARCH_SAFE_VERIFIED', {
      timeout: 20_000,
    })
    const liveReq = stub.requests.find(
      (r) => r.lastUserText.includes('SEARCH_LIVE') && r.toolResultContentsAfterLastUser.length > 0
    )
    expect(liveReq?.toolNames).toContain('web_fetch')
    expect(liveReq?.toolNames).toContain('web_search')
    expect(searx.requests[0]?.authorization).toBe(`Bearer ${SEARX_SECRET}`)
    const searchOutput = liveReq?.toolResultContentsAfterLastUser.join('\n') ?? ''
    expect(searchOutput).toContain('<untrusted_web_content')
    expect(searchOutput).toContain('SEARX_E2E_TITLE')
    await checkErrors1()
    // 4. Real restart persistence + 302 redirect refusal + Clear
    await app.close()
    app = undefined
    app = await launchOpenPi({
      userDataDir,
      homeDir: home,
      caPath: proxy.caPath,
      proxyUrl: proxy.proxyUrl,
    })
    const page2 = await app.firstWindow()
    const checkErrors2 = attachRuntimeTripwire(page2)
    await assertLinuxKeyringBackend(app)
    await page2.setViewportSize({ width: 1280, height: 800 })
    await expect(page2.locator('#root')).not.toBeEmpty()
    const { dialog: d3, section: s3 } = await openWebToolsSection(page2)
    await expect(s3.getByLabel('Web search provider')).toHaveValue('searxng')
    await expect(s3.getByLabel('SearXNG base URL')).toHaveValue(searx.url)
    await expect(s3.getByText('Saved in OS keychain')).toBeVisible()
    await expect(s3.getByLabel('Web search API key')).toHaveValue('')
    await d3.getByRole('button', { name: 'Close settings' }).click()
    await expect(d3).toBeHidden()
    await page2.getByRole('button', { name: 'FETCH_DOCS', exact: true }).click()
    const composer2 = page2.getByPlaceholder(/^Ask Pi about /)
    await expect(composer2).toBeVisible({ timeout: 15_000 })
    searx.setMode('redirect')
    await composer2.fill('SEARCH_REDIRECT')
    await composer2.press('Enter')
    await expect(page2.locator('.message-list')).toContainText('REDIRECT_BLOCK_VERIFIED', {
      timeout: 20_000,
    })
    expect(searx.getStolenHits()).toBe(0)
    expect(searx.requests.length).toBe(2)
    expect(searx.requests[1]?.authorization).toBe(`Bearer ${SEARX_SECRET}`)
    const redirReq = stub.requests.find(
      (r) =>
        r.lastUserText.includes('SEARCH_REDIRECT') && r.toolResultContentsAfterLastUser.length > 0
    )
    const redirOutput = redirReq?.toolResultContentsAfterLastUser.join('\n') ?? ''
    expect(redirOutput).toContain('unexpected redirect')
    expect(redirOutput).not.toContain(SEARX_SECRET)

    const { section: s4 } = await openWebToolsSection(page2)
    await s4.getByRole('button', { name: 'Clear' }).click()
    await expect(s4.getByRole('status')).toHaveText('Web search credentials cleared.')
    await expect(s4.getByLabel('Web search provider')).toHaveValue('none')
    await expect(s4.getByRole('button', { name: 'Clear' })).toHaveCount(0)
    const clearedDb = readWebToolsDb(dbPath, 'searxng', 'docs.e2e.test')
    expect(clearedDb.hasCredTable).toBe(true)
    expect(clearedDb.credCount).toBe(0)
    await checkErrors2()

    test.info().annotations.push({ type: GATE_WITNESS_TYPE, description: GATE_WITNESS })
  } finally {
    try {
      await app?.close()
    } finally {
      await Promise.allSettled([proxy?.close(), searx?.close(), stub?.close()])
      fs.rmSync(profile, { recursive: true, force: true })
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  }
})

test('verifies TLS rejectUnauthorized, coalesced post-CONNECT bytes, and trickling CONNECT wall-clock deadline', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-proxy-e2e-')))
  let proxy: Awaited<ReturnType<typeof startTlsConnectProxyAndTarget>> | undefined
  try {
    proxy = await startTlsConnectProxyAndTarget(dir, 'docs.e2e.test')
    await expect(
      pinnedHttpRequest({
        method: 'GET',
        url: new URL('https://docs.e2e.test/guide'),
        resolveHost: async () => [],
        timeoutMs: 2000,
        env: { HTTPS_PROXY: proxy.proxyUrl },
      })
    ).rejects.toThrow(/unable to verify|self[- ]signed|UNABLE_TO_GET_ISSUER_CERT/i)
    expect(proxy.getTargetHits()).toBe(0)

    proxy.setMode('coalesce-non-tls')
    await expect(
      pinnedHttpRequest({
        method: 'GET',
        url: new URL('https://docs.e2e.test/guide'),
        resolveHost: async () => [],
        timeoutMs: 2000,
        env: { HTTPS_PROXY: proxy.proxyUrl },
      })
    ).rejects.toThrow(/wrong version number|packet length|tls|ssl/i)

    await expect.poll(() => proxy?.getClosedClientSockets() ?? 0, { timeout: 2_000 }).toBe(2)
    proxy.setMode('trickle-connect')
    const startedTrickle = Date.now()
    await expect(
      pinnedHttpRequest({
        method: 'GET',
        url: new URL('https://docs.e2e.test/guide'),
        resolveHost: async () => [],
        timeoutMs: 250,
        env: { HTTPS_PROXY: proxy.proxyUrl },
      })
    ).rejects.toThrow(/timed out/i)
    expect(Date.now() - startedTrickle).toBeLessThan(1000)
    await expect.poll(() => proxy?.getClosedClientSockets() ?? 0, { timeout: 2_000 }).toBe(3)
    test.info().annotations.push({ type: GATE_WITNESS_TYPE, description: PROXY_WITNESS })
  } finally {
    await proxy?.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
