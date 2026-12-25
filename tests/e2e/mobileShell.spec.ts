import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import {
  attachRuntimeTripwire,
  pairAndOpenWorkspace,
  startE2eDaemon,
  type E2eDaemonFixture,
} from './daemonE2eHarness'
import { startStubOpenAiServer } from './stubOpenAiServer'

const FTS_TOKEN = 'COCA_MOBILE_E2E_TOKEN_4421'
const ARTIFACT_HTML =
  '<!doctype html><html><body><h1 id="art">MOBILE_ARTIFACT_OK</h1></body></html>'

async function assertNoHorizontalOverflow(page: Page, surface: string): Promise<void> {
  const metrics = await page.evaluate(() => {
    const shell = document.querySelector<HTMLElement>('.mobile-shell')
    return {
      docScroll: document.documentElement.scrollWidth,
      winWidth: window.innerWidth,
      shellScroll: shell?.scrollWidth ?? 0,
      shellClient: shell?.clientWidth ?? 0,
    }
  })
  expect(metrics.docScroll, `${surface}: document horizontal overflow`).toBeLessThanOrEqual(
    metrics.winWidth
  )
  expect(metrics.shellScroll, `${surface}: mobile-shell horizontal overflow`).toBeLessThanOrEqual(
    metrics.shellClient
  )
}

test('exercises MobileShell (<= 768px) at 390x844 with visualViewport keyboard anchoring and all 4 surfaces', async ({
  page,
}) => {
  test.skip(
    process.env.COCA_E2E_DURABLE !== '1',
    'manual/CI run: set COCA_E2E_DURABLE=1 (drives real coca-daemon + Chromium)'
  )

  test.setTimeout(90_000)
  const stub = await startStubOpenAiServer({
    artifactTitle: 'Mobile Widget',
    artifactHtml: ARTIFACT_HTML,
    ftsToken: FTS_TOKEN,
  })
  let fixture: E2eDaemonFixture | undefined
  try {
    fixture = await startE2eDaemon(stub.baseUrl)
    // Initialize a real git repo with a modified file so MobileDiffReview renders a live unified diff.
    const git = (args: string[]) =>
      execFileSync('git', args, {
        cwd: fixture?.workspace,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'E2E',
          GIT_AUTHOR_EMAIL: 'e2e@example.com',
          GIT_COMMITTER_NAME: 'E2E',
          GIT_COMMITTER_EMAIL: 'e2e@example.com',
        },
        stdio: 'pipe',
      })
    git(['init'])
    fs.writeFileSync(path.join(fixture.workspace, 'README.md'), '# hello\n')
    git(['add', 'README.md'])
    git(['commit', '-m', 'init'])
    fs.writeFileSync(path.join(fixture.workspace, 'README.md'), '# hello\nmobile diff line\n')

    const tripwire = attachRuntimeTripwire(page, 'mobile-shell')
    await page.addInitScript(() => {
      const listeners = new Map<string, Set<EventListener>>()
      const state = { height: 844, offsetTop: 0, width: 390, scale: 1 }
      const fakeVv = {
        get height() {
          return state.height
        },
        get offsetTop() {
          return state.offsetTop
        },
        get width() {
          return state.width
        },
        get scale() {
          return state.scale
        },
        addEventListener: (type: string, cb: EventListener) => {
          const set = listeners.get(type) ?? new Set()
          set.add(cb)
          listeners.set(type, set)
        },
        removeEventListener: (type: string, cb: EventListener) => {
          listeners.get(type)?.delete(cb)
        },
      }
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: fakeVv })
      Object.defineProperty(window, '__driveVv', {
        configurable: true,
        value: (height: number, offsetTop: number, ev: 'resize' | 'scroll') => {
          state.height = height
          state.offsetTop = offsetTop
          for (const cb of listeners.get(ev) ?? []) cb(new Event(ev))
        },
      })
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${fixture.endpoint}/`, { waitUntil: 'domcontentloaded' })
    await pairAndOpenWorkspace(
      page,
      fixture.endpoint,
      fixture.pairCode,
      path.basename(fixture.workspace),
      { skipGoto: true }
    )
    tripwire.setAllow401(false)

    // 1. MobileShell Inbox is default landing at 390x844; desktop chrome is absent.
    const inbox = page.locator('[data-mobile-surface="inbox"]')
    await expect(inbox).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.topbar')).toHaveCount(0)
    await expect(page.locator('.session-subheader')).toHaveCount(0)
    await expect(page.locator('.app-rail')).toHaveCount(0)
    await assertNoHorizontalOverflow(page, 'inbox')

    // 2. Open active session -> Live Run, send prompt to generate response + artifact.
    await inbox.locator('.mobile-inbox-row-main').first().click()
    const liveRun = page.locator('[data-mobile-surface="run"]')
    await expect(liveRun).toBeVisible({ timeout: 10_000 })
    await assertNoHorizontalOverflow(page, 'run')

    const textarea = liveRun.locator('.composer-box textarea')
    await expect(textarea).toBeVisible({ timeout: 10_000 })
    await textarea.fill('Build widget')
    await textarea.press('Enter')
    await expect(page.getByText(new RegExp(FTS_TOKEN))).toBeVisible({ timeout: 25_000 })

    // 3. Simulate iOS Safari window.visualViewport shrink + scroll and verify keyboard anchoring.
    // Case A: keyboard shrinks viewport to 500px at offsetTop=0
    await page.evaluate(() => {
      const drive = (window as unknown as { __driveVv?: (h: number, t: number, e: string) => void })
        .__driveVv
      drive?.(500, 0, 'resize')
    })
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.keyboardOpen))
      .toBe('true')
    const boxA = await page.evaluate(() => {
      const root = document.documentElement
      const comp = document.querySelector<HTMLElement>('.mobile-live-run-composer')
      return {
        vvHeight: root.style.getPropertyValue('--mobile-vv-height'),
        vvTop: root.style.getPropertyValue('--mobile-vv-offset-top'),
        composerBottom: comp?.getBoundingClientRect().bottom ?? 9999,
      }
    })
    expect(boxA.vvHeight).toBe('500px')
    expect(boxA.vvTop).toBe('0px')
    expect(boxA.composerBottom).toBeLessThanOrEqual(501)

    // Open composer model dropdown while keyboard is open and verify it stays above composer & inside viewport.
    await page.locator('button[title="Select model"]').first().click()
    const dropdownMetrics = await page.evaluate(() => {
      const dd = document.querySelector<HTMLElement>('.composer-model-dropdown')
      const comp = document.querySelector<HTMLElement>('.mobile-live-run-composer')
      return {
        ddTop: dd?.getBoundingClientRect().top ?? -1,
        ddBottom: dd?.getBoundingClientRect().bottom ?? 9999,
        compTop: comp?.getBoundingClientRect().top ?? 0,
      }
    })
    expect(dropdownMetrics.ddTop).toBeGreaterThanOrEqual(0)
    expect(dropdownMetrics.ddBottom).toBeLessThanOrEqual(dropdownMetrics.compTop + 2)
    await page.keyboard.press('Escape')

    // Case B: iOS Safari scrolls viewport offsetTop=60 at height=440
    await page.evaluate(() => {
      const drive = (window as unknown as { __driveVv?: (h: number, t: number, e: string) => void })
        .__driveVv
      drive?.(440, 60, 'scroll')
    })
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.documentElement.style.getPropertyValue('--mobile-vv-offset-top')
        )
      )
      .toBe('60px')
    const composerBottomB = await page.evaluate(
      () =>
        document.querySelector<HTMLElement>('.mobile-live-run-composer')?.getBoundingClientRect()
          .bottom ?? 9999
    )
    expect(composerBottomB).toBeLessThanOrEqual(501)

    // Restore full viewport before inspecting Diff and Preview surfaces.
    await page.evaluate(() => {
      const drive = (window as unknown as { __driveVv?: (h: number, t: number, e: string) => void })
        .__driveVv
      drive?.(844, 0, 'resize')
    })

    // 4. Unified Diff Review surface: no Split toggle, zero horizontal overflow.
    await page.locator('.mobile-diff-btn').click()
    const diffSurface = page.locator('[data-mobile-surface="diff"]')
    await expect(diffSurface).toBeVisible({ timeout: 10_000 })
    await expect(diffSurface.getByRole('button', { name: 'Split' })).toHaveCount(0)
    await expect(diffSurface.locator('.mobile-file-switcher')).toContainText('README.md', {
      timeout: 10_000,
    })
    await assertNoHorizontalOverflow(page, 'diff')
    await diffSurface.getByRole('button', { name: 'Back to Live Run' }).click()

    // 5. Preview & Logs surface: full-screen sandboxed artifact iframe + Logs tab.
    await page.getByRole('button', { name: 'Session menu' }).click()
    await page.getByRole('button', { name: 'Preview & Logs' }).click()
    const previewSurface = page.locator('[data-mobile-surface="preview"]')
    await expect(previewSurface).toBeVisible({ timeout: 10_000 })
    await expect(page.frameLocator('iframe[sandbox="allow-scripts"]').locator('#art')).toHaveText(
      'MOBILE_ARTIFACT_OK',
      { timeout: 10_000 }
    )
    await assertNoHorizontalOverflow(page, 'preview-artifacts')
    await previewSurface.getByRole('button', { name: 'Logs' }).click()
    await assertNoHorizontalOverflow(page, 'preview-logs')
    await previewSurface.getByRole('button', { name: 'Back to Live Run' }).click()

    // 6. Minimal Mobile Settings sheet (zero 11-tab desktop Coca Settings) + Sign out / Unpair.
    await page.getByRole('button', { name: 'Session menu' }).click()
    await page.getByRole('button', { name: 'Settings' }).click()
    const sheet = page.locator('dialog.mobile-sheet[open]')
    await expect(sheet).toBeVisible({ timeout: 5_000 })
    await expect(page.getByRole('dialog', { name: 'Coca Settings' })).toHaveCount(0)
    await expect(sheet.getByText('Daemon Connection')).toBeVisible()
    await sheet.getByRole('button', { name: 'Sign out / Unpair' }).click()
    await expect(page.getByRole('heading', { name: 'Connect to Coca Daemon' })).toBeVisible({
      timeout: 10_000,
    })
    expect(await page.evaluate(() => localStorage.getItem('coca:web:deviceToken'))).toBeNull()

    await tripwire.check()
  } finally {
    try {
      await fixture?.cleanup()
    } finally {
      await stub.close()
    }
  }
})
