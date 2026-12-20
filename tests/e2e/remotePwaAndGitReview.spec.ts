import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type _electron as ElectronApi, type Page } from '@playwright/test'
import {
  assertCustomOtherForbiddenWhenControlOff,
  enableRemoteAndGetCode,
  launchOpenPiForE2e,
  openRemoteSettingsDialog,
  openSandboxedPwaWindow,
  readGitCommitSnapshot,
} from './helpers/remotePwaActions'
import {
  attachRuntimeTripwire,
  initGitReviewWorkspace,
  seedRemotePwaAgentConfig,
  startRemotePwaOpenAiStub,
} from './helpers/remotePwaStub'

const GATE_WITNESS_TYPE = 'gate-body-completed'
const PWA_WITNESS = 'remote-pwa-e2e'
const GIT_REVIEW_WITNESS = 'git-review-resize-e2e'

test('verifies Mobile PWA pairing, SSE ask_question, controlEnabled 403 guard, remote prompt, and revocation', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron Mobile PWA + Git/Review E2E)'
  )

  test.setTimeout(55_000)
  const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-pwa-e2e-')))
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-pwa-ws-')))
  const home = path.join(profile, 'home')
  const userDataDir = path.join(profile, 'user-data')
  let app: Awaited<ReturnType<typeof ElectronApi.launch>> | undefined
  let pwaPage: Page | undefined
  let stub: Awaited<ReturnType<typeof startRemotePwaOpenAiStub>> | undefined

  try {
    stub = await startRemotePwaOpenAiStub()
    seedRemotePwaAgentConfig(path.join(home, '.pi', 'agent'), stub.baseUrl)
    app = await launchOpenPiForE2e(userDataDir, home, {
      OPENPI_E2E_STUB_KEY: 'e2e-remote-stub',
      OPENPI_REMOTE_HOST: '127.0.0.1',
      OPENPI_REMOTE_PORT: '0',
    })
    const page = await app.firstWindow()
    const checkDesktopErrors = attachRuntimeTripwire(page, 'desktop')
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.locator('#root')).not.toBeEmpty()
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, workspace)
    await page.evaluate(() => window.openpi.pickWorkspace())
    const composer = page.getByPlaceholder(/^Ask Pi about /)
    await expect(composer).toBeVisible({ timeout: 25_000 })

    const { port, code } = await enableRemoteAndGetCode(page)
    const baseUrl = `http://127.0.0.1:${port}`
    pwaPage = await openSandboxedPwaWindow(app, `${baseUrl}/`)
    const checkPwaErrors = attachRuntimeTripwire(pwaPage, 'pwa', { allowHttpStatus: [401, 403] })
    await expect(pwaPage.getByRole('heading', { name: 'Pair with OpenPi' })).toBeVisible({
      timeout: 10_000,
    })

    // Wrong code fails 403; real code pairs and activates SSE stream.
    const wrongCode = code === '000001' ? '000002' : '000001'
    await pwaPage.getByLabel('Pairing code').fill(wrongCode)
    await pwaPage.getByRole('button', { name: 'Pair', exact: true }).click()
    await expect(pwaPage.getByText(/That code did not match/)).toBeVisible({ timeout: 5_000 })

    await pwaPage.getByLabel('Pairing code').fill(code)
    await pwaPage.getByLabel('Device name').fill('E2E Phone')
    await pwaPage.getByRole('button', { name: 'Pair', exact: true }).click()
    await expect(pwaPage.getByRole('button', { name: 'Live' })).toBeVisible({ timeout: 10_000 })
    await expect(pwaPage.getByRole('button', { name: 'Sessions' })).toBeVisible()
    await expect(pwaPage.getByRole('button', { name: 'Changes' })).toBeVisible()
    await expect(pwaPage.getByRole('status')).toHaveText('streaming', { timeout: 10_000 })
    expect(await pwaPage.evaluate(() => localStorage.getItem('openpi-remote-token'))).toBeTruthy()

    // Remount Desktop Settings to verify paired device persists in SQLite list.
    const d2 = await openRemoteSettingsDialog(page)
    await expect(d2.getByText('E2E Phone')).toBeVisible()
    await expect(d2.getByText('Active', { exact: true })).toBeVisible()
    await d2.getByRole('button', { name: 'Close settings' }).click()
    await expect(d2).toBeHidden()

    // Trigger ask_question from Desktop and assert non-vacuous baseline on both surfaces.
    await composer.fill('ASK_FROM_PWA')
    await composer.press('Enter')
    const desktopAsk = page.getByRole('region', { name: 'Agent question' })
    await expect(desktopAsk).toContainText('Choose remote target?', { timeout: 15_000 })
    const pwaAsk = pwaPage.getByRole('region', { name: 'Questions to answer' })
    await expect(pwaAsk).toContainText('Fast lane', { timeout: 10_000 })
    await expect(pwaPage.getByLabel('Other answer for question 1')).toBeDisabled()
    await expect(pwaPage.getByText(/Enable Remote control on desktop/)).toBeVisible()

    // Server-side 403 probe: custom `Other` text is refused when controlEnabled is false.
    await assertCustomOtherForbiddenWhenControlOff(pwaPage, baseUrl)

    // Submit answer from PWA and verify both surfaces settle with exact tool output.
    await pwaAsk.getByText('Fast lane').click()
    await pwaAsk.getByRole('button', { name: 'Submit answers' }).click()
    await expect(desktopAsk).toBeHidden({ timeout: 10_000 })
    await expect(page.locator('.message-list')).toContainText('PWA_ASK_VERIFIED', {
      timeout: 20_000,
    })
    await expect(pwaPage.locator('main')).toContainText('PWA_ASK_VERIFIED', { timeout: 15_000 })
    const askResultReq = stub.requests.find(
      (r) => r.lastUserText.includes('ASK_FROM_PWA') && r.toolResultCount > 0
    )
    expect(askResultReq?.toolResultContentsAfterLastUser.join('\n')).toContain(
      'A1: (Recommended) Fast lane'
    )

    // Enable Remote control -> PWA sends prompt -> both surfaces display reply.
    const d3 = await openRemoteSettingsDialog(page)
    const controlSwitch = d3.getByRole('switch', { name: 'Remote control' })
    await controlSwitch.click()
    await expect(controlSwitch).toHaveAttribute('aria-checked', 'true')
    await d3.getByRole('button', { name: 'Close settings' }).click()
    await expect(d3).toBeHidden()
    const pwaInput = pwaPage.getByPlaceholder(/Send prompt to active desktop session/)
    await expect(pwaInput).toBeEnabled({ timeout: 10_000 })
    await pwaInput.fill('REMOTE_PROMPT_PING')
    await pwaPage.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.locator('.message-list')).toContainText('PWA_CONTROL_VERIFIED', {
      timeout: 20_000,
    })
    await expect(pwaPage.locator('main')).toContainText('PWA_CONTROL_VERIFIED', { timeout: 15_000 })

    // Revoke device on Desktop -> PWA drops SSE and stays unpaired after reload.
    checkPwaErrors.allowExpectedStreamDrop()
    const d4 = await openRemoteSettingsDialog(page)
    await d4.getByRole('button', { name: 'Revoke' }).click()
    await expect(d4.getByText('Revoked', { exact: true })).toBeVisible({ timeout: 10_000 })
    await expect(pwaPage.getByRole('heading', { name: 'Pair with OpenPi' })).toBeVisible({
      timeout: 10_000,
    })
    await expect(pwaPage.getByText('This device was revoked on the desktop.')).toBeVisible()
    expect(await pwaPage.evaluate(() => localStorage.getItem('openpi-remote-token'))).toBeNull()
    await pwaPage.reload()
    await expect(pwaPage.getByRole('heading', { name: 'Pair with OpenPi' })).toBeVisible({
      timeout: 10_000,
    })

    await checkPwaErrors()
    await checkDesktopErrors()
    test.info().annotations.push({ type: GATE_WITNESS_TYPE, description: PWA_WITNESS })
  } finally {
    try {
      await pwaPage?.close()
    } finally {
      await app?.close()
      await stub?.close()
      fs.rmSync(profile, { recursive: true, force: true })
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  }
})

test('verifies Git/Review Since-Last-Seen, explicit-path commit, and live ResizeHandle ARIA bounds', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron Mobile PWA + Git/Review E2E)'
  )

  test.setTimeout(55_000)
  const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-git-e2e-')))
  const workspace = initGitReviewWorkspace()
  const home = path.join(profile, 'home')
  const userDataDir = path.join(profile, 'user-data')
  let app: Awaited<ReturnType<typeof ElectronApi.launch>> | undefined

  try {
    app = await launchOpenPiForE2e(userDataDir, home, {
      PI_OFFLINE: '1',
      ANTHROPIC_API_KEY: 'openpi-e2e-unused',
    })
    const page = await app.firstWindow()
    const checkErrors = attachRuntimeTripwire(page, 'git-review')
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(page.locator('#root')).not.toBeEmpty()
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, workspace)
    await page.evaluate(() => window.openpi.pickWorkspace())
    await expect(page.getByPlaceholder(/^Ask Pi about /)).toBeVisible({ timeout: 25_000 })

    // Open Review tab and verify Since-Last-Seen tracking and filtering.
    await page.getByRole('button', { name: 'Toggle Overview Panel' }).click()
    await page.locator('.rp-overview-item', { hasText: 'Review' }).click()
    await expect(page.getByRole('region', { name: 'Review changes' })).toBeVisible({
      timeout: 15_000,
    })
    const alphaCard = page.locator('[data-review-path="alpha.ts"]')
    const betaCard = page.locator('[data-review-path="beta.ts"]')
    await expect(alphaCard).toBeVisible({ timeout: 15_000 })
    await expect(betaCard).toBeVisible()
    await expect(page.getByRole('button', { name: 'Unreviewed (2)' })).toBeVisible()
    // Wait until alpha.ts's initial diff loads so Mark seen records alpha=2's hash before alpha=3 is written.
    await expect(alphaCard.locator('.diff-git-actions')).toBeVisible({ timeout: 10_000 })

    await alphaCard.getByRole('button', { name: 'Mark seen' }).click()
    await expect(page.getByRole('button', { name: 'Unreviewed (1)' })).toBeVisible()
    await page.getByRole('button', { name: 'Unreviewed (1)' }).click()
    await expect(betaCard).toBeVisible()
    await expect(alphaCard).toHaveCount(0)

    // Re-edit alpha.ts with the exact same line count; it must return as Updated while filtered.
    fs.writeFileSync(path.join(workspace, 'alpha.ts'), 'export const alpha = 3\n')
    await expect(page.getByRole('button', { name: 'Unreviewed (2)' })).toBeVisible({
      timeout: 15_000,
    })
    await expect(alphaCard).toBeVisible({ timeout: 15_000 })
    await expect(alphaCard).toContainText('Updated')
    await page.getByRole('button', { name: 'Unreviewed (2)' }).click()
    await expect(alphaCard).toBeVisible()

    // Stage only alpha.ts and commit with an explicit message.
    const stageAlpha = page.getByRole('button', { name: 'Stage alpha.ts' })
    await expect(
      stageAlpha.or(page.getByRole('button', { name: 'Toggle changes rail' }))
    ).toBeVisible({
      timeout: 10_000,
    })
    if (!(await stageAlpha.isVisible())) {
      await page.getByRole('button', { name: 'Toggle changes rail' }).click()
    }
    await expect(stageAlpha).toBeVisible({ timeout: 10_000 })
    await stageAlpha.click()
    await page.getByPlaceholder('Enter commit message').fill('feat: commit alpha only')
    await page.getByRole('button', { name: 'Commit Staged' }).click()

    await expect
      .poll(() => readGitCommitSnapshot(workspace), { timeout: 15_000 })
      .toEqual({
        subject: 'feat: commit alpha only',
        committed: 'alpha.ts',
        status: ' M beta.ts',
      })

    // Verify ResizeHandle ARIA bounds and live ResizeObserver response.
    const sidebarSep = page.getByRole('separator', { name: 'Resize sessions sidebar' })
    await expect(sidebarSep).toHaveAttribute('aria-valuemin', '200')
    await expect(sidebarSep).toHaveAttribute('aria-valuemax', '400')
    const sidebarNow = Number(await sidebarSep.getAttribute('aria-valuenow'))
    expect(Number.isInteger(sidebarNow) && sidebarNow >= 200 && sidebarNow <= 400).toBe(true)

    const sideSep = page.getByRole('separator', { name: 'Resize side panel' })
    await expect(sideSep).toBeVisible()
    await expect
      .poll(async () => {
        const min = Number(await sideSep.getAttribute('aria-valuemin'))
        const max = Number(await sideSep.getAttribute('aria-valuemax'))
        return max > min + 16
      })
      .toBe(true)
    const minBefore = Number(await sideSep.getAttribute('aria-valuemin'))
    const nowBefore = Number(await sideSep.getAttribute('aria-valuenow'))
    const maxBefore = Number(await sideSep.getAttribute('aria-valuemax'))
    expect(minBefore <= nowBefore && nowBefore <= maxBefore).toBe(true)
    expect(nowBefore).toBeLessThan(maxBefore)

    await sideSep.focus()
    await page.keyboard.press('ArrowLeft')
    await expect(sideSep).toHaveAttribute(
      'aria-valuenow',
      String(Math.min(maxBefore, nowBefore + 16))
    )

    await page.setViewportSize({ width: 1080, height: 800 })
    await expect
      .poll(async () => {
        const minAfter = Number(await sideSep.getAttribute('aria-valuemin'))
        const nowAfter = Number(await sideSep.getAttribute('aria-valuenow'))
        const maxAfter = Number(await sideSep.getAttribute('aria-valuemax'))
        return maxAfter < maxBefore && minAfter <= nowAfter && nowAfter <= maxAfter
      })
      .toBe(true)

    await checkErrors()
    test.info().annotations.push({ type: GATE_WITNESS_TYPE, description: GIT_REVIEW_WITNESS })
  } finally {
    await app?.close()
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
