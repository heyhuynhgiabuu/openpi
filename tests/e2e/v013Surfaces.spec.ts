import path from 'node:path'
import { expect, test } from '@playwright/test'
import {
  attachRuntimeTripwire,
  pairAndOpenWorkspace,
  startE2eDaemon,
  type E2eDaemonFixture,
} from './daemonE2eHarness'
import { startStubOpenAiServer } from './stubOpenAiServer'

const FTS_TOKEN = 'COCA_FTS_UNIQUE_TOKEN_9876'
const ARTIFACT_HTML = '<!doctype html><html><body><h1 id="art">ARTIFACT_LIVE_OK</h1></body></html>'

test('exercises v0.13 surfaces against coca-daemon in Chromium (policy prefs, uploads, artifact iframe, FTS5 search, stub gating)', async ({
  page,
}) => {
  test.skip(
    process.env.COCA_E2E_DURABLE !== '1',
    'manual/CI run: set COCA_E2E_DURABLE=1 (drives real coca-daemon + Chromium)'
  )

  test.setTimeout(90_000)
  const stub = await startStubOpenAiServer({
    artifactTitle: 'E2E Widget',
    artifactHtml: ARTIFACT_HTML,
    ftsToken: FTS_TOKEN,
  })
  let fixture: E2eDaemonFixture | undefined
  try {
    fixture = await startE2eDaemon(stub.baseUrl)
    const tripwire = attachRuntimeTripwire(page, 'v013-surfaces')
    const sessionPath = await pairAndOpenWorkspace(
      page,
      fixture.endpoint,
      fixture.pairCode,
      path.basename(fixture.workspace)
    )
    tripwire.setAllow401(false)
    const convId = Number(sessionPath.replace('durable://', ''))
    expect(Number.isInteger(convId) && convId > 0).toBe(true)

    // 1. Worktree creation is enabled; dead inline-shell stub remains hidden and unintercepted.
    await expect(page.getByRole('button', { name: 'New worktree session' })).toBeVisible()
    await expect(page.locator('.composer-hint')).not.toContainText(/shell/i)
    const textarea = page.locator('.composer-box textarea')
    await expect(textarea).toBeVisible({ timeout: 15_000 })
    await textarea.focus()
    await page.keyboard.press('ControlOrMeta+Shift+X')
    await expect(page.locator('.composer-box.is-shell-mode')).toHaveCount(0)

    // 2. Policy preferences persist on server before reload and stay 403 on raw prefs.set.
    await page.getByRole('button', { name: 'Settings' }).click()
    const settingsDialog = page.getByRole('dialog', { name: 'Coca Settings' })
    await expect(settingsDialog).toBeVisible({ timeout: 10_000 })
    await settingsDialog.getByRole('button', { name: 'Permissions' }).click()
    const strictSwitch = settingsDialog.getByRole('switch', {
      name: /Restrict agent reads from personal folders/i,
    })
    await expect(strictSwitch).toBeVisible({ timeout: 10_000 })
    await expect(strictSwitch).toHaveAttribute('aria-checked', 'true')
    const [saveResp] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().includes('/api/rpc/permissions.setPolicyPreference') &&
          r.request().method() === 'POST'
      ),
      strictSwitch.click(),
    ])
    expect(saveResp.status()).toBe(200)
    await expect(strictSwitch).toHaveAttribute('aria-checked', 'false')

    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: 'Settings' }).click()
    const reloadedDialog = page.getByRole('dialog', { name: 'Coca Settings' })
    await reloadedDialog.getByRole('button', { name: 'Permissions' }).click()
    await expect(
      reloadedDialog.getByRole('switch', { name: /Restrict agent reads from personal folders/i })
    ).toHaveAttribute('aria-checked', 'false', { timeout: 10_000 })
    await page.keyboard.press('Escape')
    await expect(reloadedDialog).toBeHidden({ timeout: 5_000 })

    const token = await page.evaluate(() => localStorage.getItem('coca:web:deviceToken'))
    expect(token).toBeTruthy()
    const rpcHeaders = {
      authorization: `Bearer ${token ?? ''}`,
      origin: fixture.endpoint,
      'content-type': 'application/json',
    }
    const deniedPref = await fetch(`${fixture.endpoint}/api/rpc/prefs.set`, {
      method: 'POST',
      headers: rpcHeaders,
      body: JSON.stringify({ key: 'policy.sandbox_strict_home_reads', value: 'false' }),
      signal: AbortSignal.timeout(10_000),
    })
    expect(deniedPref.status).toBe(403)
    expect(((await deniedPref.json()) as { error?: string }).error).toBe('forbidden_pref_key')

    // 3. Universal attachment upload + sandboxed artifact publish via 3-turn deferred tool_search flow.
    await page.locator('input[type="file"]').setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('ATTACHMENT_E2E_BODY', 'utf8'),
    })
    await expect(page.getByRole('button', { name: 'Remove notes.txt' })).toBeVisible({
      timeout: 10_000,
    })

    await textarea.fill('Build widget')
    await textarea.press('Enter')
    await expect(page.getByText(new RegExp(FTS_TOKEN))).toBeVisible({ timeout: 25_000 })
    expect(
      stub.capturedUserTexts.some((t) => t.includes('<attached_file ') && t.includes('notes.txt'))
    ).toBe(true)

    const listAttachments = async () => {
      const res = await fetch(`${fixture?.endpoint}/api/rpc/attachments.list`, {
        method: 'POST',
        headers: rpcHeaders,
        body: JSON.stringify({ conversationId: convId }),
        signal: AbortSignal.timeout(10_000),
      })
      expect(res.status).toBe(200)
      return (await res.json()) as {
        data?: { attachments?: Array<{ id: string; name: string; url: string }> }
      }
    }
    const uploaded = (await listAttachments()).data?.attachments?.find(
      (a) => a.name === 'notes.txt'
    )
    expect(uploaded).toBeDefined()
    const fileUrl = `${fixture.endpoint}${uploaded?.url ?? ''}`
    const unauthFile = await fetch(fileUrl, { signal: AbortSignal.timeout(10_000) })
    expect(unauthFile.status).toBe(401)
    expect(
      (await page.context().cookies(fixture.endpoint)).some((c) => c.name === 'coca_file_session')
    ).toBe(false)
    const cookies = await page.context().cookies(fileUrl)
    const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ')
    expect(cookieHeader).toContain('coca_file_session=')
    const authFile = await fetch(fileUrl, {
      headers: { cookie: cookieHeader },
      signal: AbortSignal.timeout(10_000),
    })
    expect(authFile.status).toBe(200)
    expect(authFile.headers.get('content-disposition')).toContain('attachment')
    expect(authFile.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'")
    expect(await authFile.text()).toBe('ATTACHMENT_E2E_BODY')

    const deleteBtn = page.getByRole('button', { name: 'Delete saved notes.txt' })
    await expect(deleteBtn).toBeVisible({ timeout: 10_000 })
    const [delResp] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().includes('/api/rpc/attachments.delete') && r.request().method() === 'POST'
      ),
      deleteBtn.click(),
    ])
    expect(delResp.status()).toBe(200)
    expect(((await delResp.json()) as { data?: { deleted?: boolean } }).data?.deleted).toBe(true)
    await expect(deleteBtn).toHaveCount(0)
    expect((await listAttachments()).data?.attachments?.some((a) => a.name === 'notes.txt')).toBe(
      false
    )

    // Open sandboxed artifact iframe before and after reload, and verify HTTP CSP headers.
    const openArtifactFromGroup = async () => {
      const turn = page.locator('.assistant-message-row').filter({ hasText: FTS_TOKEN })
      const toggle = turn.getByRole('button', { name: /Used 2 tools/i })
      await expect(toggle).toHaveAttribute('aria-expanded', 'false', { timeout: 10_000 })
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await turn.getByRole('button', { name: 'Open artifact' }).click()
    }
    await openArtifactFromGroup()
    const iframe = page.locator('iframe[sandbox="allow-scripts"]')
    await expect(page.frameLocator('iframe[sandbox="allow-scripts"]').locator('#art')).toHaveText(
      'ARTIFACT_LIVE_OK',
      { timeout: 10_000 }
    )
    const iframeSrc = await iframe.getAttribute('src')
    expect(iframeSrc).toMatch(/^\/api\/files\/artifact\//)
    const artResp = await fetch(`${fixture.endpoint}${iframeSrc ?? ''}`, {
      headers: { cookie: cookieHeader },
      signal: AbortSignal.timeout(10_000),
    })
    expect(artResp.status).toBe(200)
    const artCsp = artResp.headers.get('content-security-policy') ?? ''
    expect(artCsp).toContain('sandbox allow-scripts;')
    expect(artCsp).toContain("connect-src 'none'")

    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByText(new RegExp(FTS_TOKEN))).toBeVisible({ timeout: 15_000 })
    await openArtifactFromGroup()
    await expect(page.frameLocator('iframe[sandbox="allow-scripts"]').locator('#art')).toHaveText(
      'ARTIFACT_LIVE_OK',
      { timeout: 10_000 }
    )

    // 4. SQLite FTS5 session search surfaces a real palette option (not .cpal-empty).
    await page.keyboard.press('ControlOrMeta+Shift+P')
    const palette = page.getByRole('dialog', { name: 'Command palette' })
    await expect(palette).toBeVisible({ timeout: 10_000 })
    const [searchResp] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().includes('/api/rpc/sessions.searchFts') && r.request().method() === 'POST'
      ),
      palette.locator('input').fill(FTS_TOKEN),
    ])
    expect(searchResp.status()).toBe(200)
    await expect(palette.getByRole('option').filter({ hasText: FTS_TOKEN })).toBeVisible({
      timeout: 10_000,
    })

    await tripwire.check()
  } finally {
    try {
      await fixture?.cleanup()
    } finally {
      await stub.close()
    }
  }
})
