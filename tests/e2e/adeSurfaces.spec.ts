import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron as electron, expect, test } from '@playwright/test'
import { z } from 'zod'

const worktreeRowListSchema = z.array(
  z.object({
    root_cwd: z.string(),
    worktree_path: z.string(),
    branch_name: z.string(),
  })
)
const countRowSchema = z.object({ cnt: z.number() }).optional()

/**
 * End-to-end verification of the 4 ADE surfaces on the real built Electron app:
 *   - PR 1: Preview-first File Reader (rendered Markdown + Shiki code, lazy CM6 only on Raw)
 *   - PR 2: Conversation turn surface (shell turn card expand without Composer overlap)
 *   - PR 3: Unified Right Surface (Overview tab + FileTabBar '+' NewTabLauncher)
 *   - PR 4: Worktree UI end-to-end (TopBar button -> openpi/<id> branch, Worktree badge,
 *           root repo name, SQLite session_worktrees, zero workspace pollution, rootCwd fallback)
 *           + /btw Side Question tab with @file picker
 *
 * Needs no LLM key (gated by OPENPI_E2E_DURABLE=1, matching durableGate.spec.ts).
 * Set OPENPI_E2E_SCREENSHOT_DIR to capture 1280x800 Dark & Light screenshots for visual inspection.
 */

function initGitWorkspace(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-ade-ws-')))
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'README.md'),
    '# OpenPi ADE Verification\n\nPreview-first markdown reader with fenced code:\n\n```ts\nexport const answer = 42\n```\n'
  )
  fs.writeFileSync(
    path.join(dir, 'src', 'sample.ts'),
    'export function greet(name: string): string {\n  return `Hello ${name}`\n}\n'
  )
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'ade-e2e@openpi.test'], {
    cwd: dir,
    stdio: 'ignore',
  })
  execFileSync('git', ['config', 'user.name', 'OpenPi ADE E2E'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['add', 'README.md', 'src/sample.ts'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'chore: seed ade fixture'], { cwd: dir, stdio: 'ignore' })
  return dir
}

test('exercises ADE surfaces (Preview, Overview, Launcher, /btw, Worktree UI) on real Electron', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron ADE surfaces)'
  )

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-ade-e2e-'))
  const workspace = initGitWorkspace()
  const workspaceBasename = path.basename(workspace)
  const home = path.join(profile, 'home')
  fs.mkdirSync(home, { recursive: true })

  const screenshotDir = process.env.OPENPI_E2E_SCREENSHOT_DIR?.trim() || null
  if (screenshotDir) fs.mkdirSync(screenshotDir, { recursive: true })

  test.setTimeout(150_000)
  const { PI_CODING_AGENT_DIR: _ignoredAgentDir, ...inheritedEnv } = process.env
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
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.locator('#root')).not.toBeEmpty()

    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, workspace)

    await page.evaluate(async () => {
      await window.openpi.pickWorkspace()
    })

    const composer = page.locator('textarea').first()
    await expect(composer).toBeVisible({ timeout: 60_000 })

    // 0. PR A: Model picker must be populated immediately (never "No model" / "No models match")
    const modelBtn = page.locator('button[title="Select model"]')
    await expect(modelBtn).toBeVisible({ timeout: 15_000 })
    await expect(modelBtn).not.toContainText('No model')
    await modelBtn.click()
    await expect(page.locator('.composer-model-dropdown .composer-drop-item').first()).toBeVisible({
      timeout: 15_000,
    })
    await expect(page.locator('.composer-model-dropdown .cmd-empty')).toHaveCount(0)
    await modelBtn.click()

    // 1. PR 3 / PR B2: Floating Overview card starts closed -> toggle open -> click Files -> docked Side Panel
    await expect(page.locator('.overview-float-card')).toHaveCount(0)
    await page.getByRole('button', { name: 'Toggle Overview Panel' }).click()
    await expect(page.locator('.overview-float-card')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.rp-overview')).toBeVisible()
    await expect(page.locator('.rp-overview-item', { hasText: 'Side Question' })).toBeVisible()

    // 2. PR 1: Unified Side Panel + Workspace FileTree rail -> Preview-first File Reader
    await page.locator('.rp-overview-item', { hasText: 'Files' }).click()
    await expect(page.locator('.overview-float-card')).toBeHidden()
    const readmeRow = page
      .locator('.side-panel-file-rail', { hasText: 'README.md' })
      .getByText('README.md')
    await expect(readmeRow.first()).toBeVisible({ timeout: 15_000 })
    await readmeRow.first().click()

    await expect(page.locator('.fv-topbar-filename')).toContainText('README.md', {
      timeout: 15_000,
    })
    await expect(page.locator('.side-panel-file-rail')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'OpenPi ADE Verification' })).toBeVisible({
      timeout: 15_000,
    })
    expect(await page.locator('.cm-editor').count()).toBe(0)

    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'ade-dark-preview.png') })
    }

    // Switch to Raw -> CM6 lazy-mounts
    await page.locator('.fv-mode-switch button[role="tab"]', { hasText: 'Raw' }).click()
    await expect(page.locator('.cm-editor')).toBeVisible({ timeout: 15_000 })

    // 3. PR 3: FileTabBar '+' -> NewTabLauncher
    await page.locator('button[aria-label="New tab"]').click()
    await expect(page.locator('.new-tab-launcher')).toBeVisible({ timeout: 10_000 })

    // 4. PR 4b: /btw Side Question tab via launcher + @file picker
    await page.locator('.new-tab-item', { hasText: 'Side Question' }).click()
    await expect(page.locator('.side-question')).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('textarea[aria-label="Side question input"]')).toBeVisible()
    await page.locator('button[aria-label="Attach workspace file"]').click()
    await expect(page.locator('input[aria-label="Filter files to attach"]')).toBeVisible({
      timeout: 10_000,
    })

    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'ade-dark-sidequestion.png') })
    }

    // 5. PR 2: Conversation turn surface (shell command runs & expands cleanly)
    await composer.click()
    await page.keyboard.press('Shift+Meta+X')
    await expect(composer).toHaveAttribute('placeholder', 'Enter shell command…')
    await composer.fill('echo ADE_SURFACE_$(echo VERIFIED)')
    await composer.press('Enter')

    const shellHeader = page.locator('.message-list .tool-ran-header').first()
    await expect(shellHeader.locator('.tool-chevron')).toBeVisible({ timeout: 30_000 })
    await shellHeader.click()
    await expect(page.locator('.message-list')).toContainText('ADE_SURFACE_VERIFIED', {
      timeout: 15_000,
    })

    // 6. PR 4a: Worktree Session end-to-end from the sidebar button
    const wtButton = page.locator('.sidebar-new-row button[aria-label="New worktree session"]')
    await expect(wtButton).toBeVisible()
    await wtButton.click()

    const wtChip = page.locator('.session-subheader [data-location="worktree"]')
    await expect(wtChip).toBeVisible({ timeout: 30_000 })
    await expect(wtChip).toHaveText('Worktree')
    await expect(page.locator('.session-subheader-branch')).toContainText('openpi/', {
      timeout: 15_000,
    })
    await expect(page.locator('.session-subheader-workspace')).toHaveText(workspaceBasename)

    if (screenshotDir) {
      if (!(await page.locator('.overview-float-card').isVisible())) {
        await page.getByRole('button', { name: 'Toggle Overview Panel' }).click()
      }
      await page.evaluate(() => {
        document.documentElement.setAttribute('data-color-scheme', 'dark')
      })
      await page.waitForTimeout(150)
      await page.screenshot({ path: path.join(screenshotDir, 'ade-dark-worktree.png') })
      await page.evaluate(() => {
        document.documentElement.setAttribute('data-color-scheme', 'light')
      })
      await page.waitForTimeout(150)
      await page.screenshot({ path: path.join(screenshotDir, 'ade-light-overview.png') })
      await page.evaluate(() => {
        document.documentElement.removeAttribute('data-color-scheme')
      })
    }

    // Verify SQLite session_worktrees row + zero workspaces pollution
    const dbPath = path.join(profile, 'user-data', 'openpi.sqlite')
    await expect
      .poll(
        () => {
          if (!fs.existsSync(dbPath)) return null
          const db = new DatabaseSync(dbPath, { readOnly: true })
          const wtRows = worktreeRowListSchema.parse(
            db.prepare('SELECT root_cwd, worktree_path, branch_name FROM session_worktrees').all()
          )
          const wsCount = countRowSchema.parse(
            db.prepare('SELECT count(*) AS cnt FROM workspaces').get()
          )
          db.close()
          if (wtRows.length !== 1) return null
          return {
            branchStartsWithOpenpi: wtRows[0].branch_name.startsWith('openpi/'),
            worktreeExists: fs.existsSync(wtRows[0].worktree_path),
            rootMatches: wtRows[0].root_cwd === workspace,
            workspaceCount: Number(wsCount?.cnt ?? 0),
          }
        },
        { timeout: 20_000 }
      )
      .toEqual({
        branchStartsWithOpenpi: true,
        worktreeExists: true,
        rootMatches: true,
        workspaceCount: 1,
      })

    // Creating a normal session from inside the worktree session must succeed via rootCwd fallback
    await page.locator('.sidebar-new-row button[aria-label="New session"]').click()
    await expect(wtChip).toBeHidden({ timeout: 20_000 })
    await expect(page.locator('.session-subheader-workspace')).toHaveText(workspaceBasename)
  } finally {
    await app?.close()
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
