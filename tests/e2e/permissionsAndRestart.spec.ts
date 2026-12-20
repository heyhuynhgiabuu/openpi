import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron as electron, expect, test } from '@playwright/test'
import { startLocalSiteServer, startOpenAiStubServer } from './helpers/openaiStubServer'

/**
 * Real Electron E2E covering post-v0.8.0 surfaces without live LLM keys or prod test backdoors:
 *   1. Composer `<PermissionPicker />` (`Scoped` -> `Strict` -> `Scoped`) + Settings Rules drawer
 *      persistence into `openpi.sqlite` (`permission_rules`).
 *   2. Real `parkAtGate` triggered by an outside-workspace `write` tool call from a local
 *      `127.0.0.1` OpenAI-SSE stub via `models.json`, surviving a real `app.close()` + relaunch.
 *   3. Approving the rehydrated gate BEFORE opening the session from the sidebar — proving the
 *      restart-gate background orphan fix writes the file, runs Turn 2, and syncs `sessions`.
 *   4. `AppRail`, `TopBarSessionTabs` (`Home` <-> session tab), and Browser tab localhost routing.
 */

const GATE_WITNESS_TYPE = 'gate-body-completed'
const GATE_WITNESS = 'permissions-restart-e2e'
const OUTSIDE_CONTENT = 'E2E_RESTART_PROOF'
const COMPLETION_HALVES = ['RESTART_GATE_', 'VERIFIED'] as const
const COMPLETION_TOKEN = `${COMPLETION_HALVES[0]}${COMPLETION_HALVES[1]}`

function querySqliteSnapshot(dbPath: string, workspace: string, deniedRulePattern: string) {
  if (!fs.existsSync(dbPath)) {
    return { sleepingTasks: 0, deniedRules: 0, maxMessageCount: 0 }
  }
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const gateRow = db
      .prepare("SELECT count(*) AS cnt FROM pi_tasks WHERE status = 'sleeping'")
      .get() as { cnt: number } | undefined
    const ruleRow = db
      .prepare("SELECT count(*) AS cnt FROM permission_rules WHERE pattern = ? AND action = 'deny'")
      .get(deniedRulePattern) as { cnt: number } | undefined
    const sessionRow = db
      .prepare(
        'SELECT coalesce(max(message_count), 0) AS cnt FROM sessions WHERE durable_conversation_id IS NOT NULL AND cwd = ?'
      )
      .get(workspace) as { cnt: number } | undefined
    return {
      sleepingTasks: Number(gateRow?.cnt ?? 0),
      deniedRules: Number(ruleRow?.cnt ?? 0),
      maxMessageCount: Number(sessionRow?.cnt ?? 0),
    }
  } finally {
    db.close()
  }
}

function launchOpenPi(userDataDir: string, homeDir: string) {
  const {
    PI_CODING_AGENT_DIR: _a,
    OPENPI_AGENT_DIR: _b,
    ANTHROPIC_API_KEY: _c,
    OPENAI_API_KEY: _d,
    GEMINI_API_KEY: _e,
    HIVE_API_KEY: _f,
    ...inheritedEnv
  } = process.env
  return electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: {
      ...inheritedEnv,
      HOME: homeDir,
      USERPROFILE: homeDir,
      OPENPI_DISABLE_AUTO_UPDATE: '1',
      PI_SKIP_VERSION_CHECK: '1',
      OPENPI_E2E_STUB_KEY: 'e2e-local-stub',
    },
  })
}

test('verifies permissions UI, durable parkAtGate across real restart, and shell/browser surfaces', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron permissions + restart gate)'
  )

  test.setTimeout(180_000)
  const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-perm-e2e-')))
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-perm-ws-')))
  const home = path.join(profile, 'home')
  const agentDir = path.join(home, '.pi', 'agent')
  const userDataDir = path.join(profile, 'user-data')
  const dbPath = path.join(userDataDir, 'openpi.sqlite')
  const outsideFile = path.join(profile, 'outside-target.txt')
  const deniedRulePattern = path.join(profile, 'denied-e2e-target')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  let stub: Awaited<ReturnType<typeof startOpenAiStubServer>> | undefined
  let site: Awaited<ReturnType<typeof startLocalSiteServer>> | undefined
  try {
    fs.mkdirSync(agentDir, { recursive: true })
    stub = await startOpenAiStubServer({
      outsideFilePath: outsideFile,
      outsideFileContent: OUTSIDE_CONTENT,
      completionHalves: COMPLETION_HALVES,
    })
    site = await startLocalSiteServer()

    fs.writeFileSync(
      path.join(agentDir, 'models.json'),
      JSON.stringify(
        {
          providers: {
            'e2e-stub': {
              name: 'E2E Stub',
              baseUrl: stub.baseUrl,
              api: 'openai-completions',
              apiKey: '$OPENPI_E2E_STUB_KEY',
              models: [
                { id: 'stub-model', name: 'Stub Model', contextWindow: 128000, maxTokens: 4096 },
              ],
            },
          },
        },
        null,
        2
      )
    )
    fs.writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({ defaultProvider: 'e2e-stub', defaultModel: 'stub-model' }, null, 2)
    )

    // ── Launch #1: Permissions UI + Rules Drawer + trigger parked durable gate ──
    app = await launchOpenPi(userDataDir, home)
    const page1 = await app.firstWindow()
    await page1.setViewportSize({ width: 1280, height: 800 })
    await expect(page1.locator('#root')).not.toBeEmpty()

    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, workspace)
    await page1.evaluate(async () => {
      await window.openpi.pickWorkspace()
    })

    const composer1 = page1.locator('textarea').first()
    await expect(composer1).toBeVisible({ timeout: 60_000 })

    // 1. Composer <PermissionPicker /> roundtrip: Scoped -> Strict -> Scoped.
    const permBtn = page1.locator('.composer-permission-btn')
    await expect(permBtn).toContainText('Scoped', { timeout: 15_000 })
    await permBtn.click()
    await page1.locator('.composer-permission-option', { hasText: 'Strict' }).click()
    await expect(permBtn).toContainText('Strict')
    await permBtn.click()
    await page1.locator('.composer-permission-option', { hasText: 'Scoped' }).click()
    await expect(permBtn).toContainText('Scoped')

    // 2. Settings -> Permissions -> Advanced -> File tool rules -> SQLite persistence.
    await page1.locator('nav.app-rail button[aria-label="Settings"]').click()
    await page1.locator('button.customizations-tab[data-tab="permissions"]').click()
    await page1.locator('button.osp-perm-adv-toggle').click()
    await page1
      .locator('.osp-row', { hasText: 'File tool rules' })
      .getByRole('button', { name: 'Open' })
      .click()
    await page1.locator('select[aria-label="File reads action"]').selectOption('deny')
    const fileReadGroup = page1.locator('.osp-perm-group', { hasText: 'File reads' })
    await fileReadGroup.locator('input.osp-perm-pattern-input').fill(deniedRulePattern)
    await fileReadGroup.getByRole('button', { name: 'Add' }).click()
    await expect(fileReadGroup.locator('.osp-perm-rule-row')).toContainText(deniedRulePattern)
    await expect
      .poll(() => querySqliteSnapshot(dbPath, workspace, deniedRulePattern).deniedRules, {
        timeout: 10_000,
      })
      .toBe(1)
    await page1.keyboard.press('Escape')

    // 3. Send prompt -> stub emits outside-workspace write -> durable parkAtGate opens confirm dock.
    await composer1.click()
    await composer1.fill('Write the outside file')
    await composer1.press('Enter')
    const confirmDock = page1
      .getByRole('alertdialog')
      .filter({ has: page1.locator('.confirm-dock-card') })
    await expect(confirmDock).toBeVisible({ timeout: 30_000 })
    await expect(confirmDock).not.toHaveAttribute('aria-modal', 'true')
    await expect(page1.locator('.ask-modal')).toHaveCount(0)
    expect(fs.existsSync(outsideFile)).toBe(false)
    await expect
      .poll(() => querySqliteSnapshot(dbPath, workspace, deniedRulePattern).sleepingTasks, {
        timeout: 15_000,
      })
      .toBeGreaterThanOrEqual(1)

    // ── Real App Restart (same userData + HOME, stub stays up) ───────────────────
    await app.close()
    app = undefined

    app = await launchOpenPi(userDataDir, home)
    const page2 = await app.firstWindow()
    await page2.setViewportSize({ width: 1280, height: 800 })
    await expect(page2.locator('#root')).not.toBeEmpty()

    // 4. Do NOT click the session in the sidebar: gate must rehydrate automatically on startup!
    const modal = page2.locator('.ask-modal')
    await expect(modal).toBeVisible({ timeout: 60_000 })
    const allowBtn = modal.getByRole('button', { name: /^(Allow once|Yes)$/ })
    await allowBtn.click()

    // 5. File written on disk, Turn 2 receives tool result, sessions row syncs in background.
    await expect.poll(() => fs.existsSync(outsideFile), { timeout: 30_000 }).toBe(true)
    expect(fs.readFileSync(outsideFile, 'utf8')).toBe(OUTSIDE_CONTENT)
    await expect
      .poll(() => stub?.requests.some((r) => r.hasToolResult) ?? false, { timeout: 30_000 })
      .toBe(true)
    await expect
      .poll(() => querySqliteSnapshot(dbPath, workspace, deniedRulePattern), { timeout: 30_000 })
      .toMatchObject({ sleepingTasks: 0, deniedRules: 1 })
    await expect
      .poll(() => querySqliteSnapshot(dbPath, workspace, deniedRulePattern).maxMessageCount, {
        timeout: 30_000,
      })
      .toBeGreaterThanOrEqual(2)

    // 6. Open session from sidebar -> verify Turn 2 assembled token renders in conversation.
    const sessionRow = page2.locator('.sidebar-session-open').first()
    await expect(sessionRow).toBeVisible({ timeout: 20_000 })
    await sessionRow.click()
    await expect(page2.locator('.message-list')).toContainText(COMPLETION_TOKEN, {
      timeout: 30_000,
    })

    // 7. AppRail + TopBarSessionTabs (Home <-> session tab).
    await expect(page2.locator('nav.app-rail')).toBeVisible()
    await page2.locator('.topbar-tab--home button[aria-label="Home"]').click()
    await expect(page2.locator('.topbar-tab--home')).toHaveAttribute('data-active', 'true')
    await page2.locator('.topbar-tab:not(.topbar-tab--home) .topbar-tab-main').first().click()
    await expect(page2.locator('.message-list')).toContainText(COMPLETION_TOKEN, {
      timeout: 15_000,
    })

    // 8. Browser tab localhost routing via Overview -> Browser.
    if (!(await page2.locator('.rp-overview-item', { hasText: 'Browser' }).isVisible())) {
      await page2.getByRole('button', { name: 'Toggle Overview Panel' }).click()
    }
    await page2.locator('.rp-overview-item', { hasText: 'Browser' }).click()
    const addressInput = page2.locator('input.browser-address')
    await expect(addressInput).toBeVisible({ timeout: 15_000 })
    await addressInput.fill(site.url)
    await addressInput.press('Enter')
    await expect.poll(() => site?.getHits() ?? 0, { timeout: 20_000 }).toBeGreaterThanOrEqual(1)
    await expect(addressInput).toHaveAttribute('title', 'OpenPi E2E Localhost', { timeout: 20_000 })
    await expect(addressInput).toHaveValue(site.url, { timeout: 20_000 })
    await expect(page2.locator('.browser-blocked')).toHaveCount(0)

    test.info().annotations.push({ type: GATE_WITNESS_TYPE, description: GATE_WITNESS })
  } finally {
    await app?.close()
    await Promise.allSettled([stub?.close(), site?.close()])
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
