import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { startOrchestratorStubServer } from './helpers/orchestratorStubServer'

/**
 * Real Electron E2E covering Orchestrator handoff & post-v0.9.0 desktop surfaces without live keys:
 *   1. Settings -> Tools & MCP Manager (`+ Add server` stdio server -> persists in mcp.json -> Remove).
 *   2. Settings -> Orchestrator Settings (configure Planner + Executor) & Subagent Models section.
 *   3. Unified Model/Thinking Picker -> Orchestrator submenu search & activation -> real
 *      `exit_plan_mode` Planner (`stub-planner`) -> Executor (`stub-executor`) handoff.
 *   4. Fork v2 (`Forked from` lineage banner) + Side Question composer UI parity.
 */

const GATE_WITNESS_TYPE = 'gate-body-completed'
const GATE_WITNESS = 'orchestrator-surfaces-e2e'
const COMPLETION_HALVES = ['ORCH_HANDOFF_', 'VERIFIED'] as const
const COMPLETION_TOKEN = `${COMPLETION_HALVES[0]}${COMPLETION_HALVES[1]}`

function initGitWorkspace(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-orch-ws-')))
  fs.writeFileSync(path.join(dir, 'README.md'), '# Orchestrator E2E Workspace\n')
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'orch-e2e@openpi.test'], {
    cwd: dir,
    stdio: 'ignore',
  })
  execFileSync('git', ['config', 'user.name', 'OpenPi Orch E2E'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'chore: seed orchestrator fixture'], {
    cwd: dir,
    stdio: 'ignore',
  })
  return dir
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
      OPENPI_E2E_STUB_KEY: 'e2e-orch-stub',
    },
  })
}

test('verifies Orchestrator exit_plan_mode handoff, Settings MCP/Subagents, Fork v2, and Side Question UI', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron orchestrator + surfaces)'
  )

  test.setTimeout(240_000)
  const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-orch-e2e-')))
  const workspace = initGitWorkspace()
  const home = path.join(profile, 'home')
  const agentDir = path.join(home, '.pi', 'agent')
  const userDataDir = path.join(profile, 'user-data')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  let stub: Awaited<ReturnType<typeof startOrchestratorStubServer>> | undefined

  try {
    fs.mkdirSync(agentDir, { recursive: true })
    stub = await startOrchestratorStubServer({
      askQuestion: {
        question: 'Which delivery format?',
        options: ['(Recommended) Concise token', 'Verbose JSON'],
      },
      planText: `1. Reply with the exact token ${COMPLETION_TOKEN}.`,
      completionHalves: COMPLETION_HALVES,
    })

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
                {
                  id: 'stub-planner',
                  name: 'Stub Planner',
                  reasoning: true,
                  contextWindow: 128000,
                  maxTokens: 4096,
                },
                {
                  id: 'stub-executor',
                  name: 'Stub Executor',
                  reasoning: false,
                  contextWindow: 128000,
                  maxTokens: 4096,
                },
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
      JSON.stringify({ defaultProvider: 'e2e-stub', defaultModel: 'stub-planner' }, null, 2)
    )

    app = await launchOpenPi(userDataDir, home)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.locator('#root')).not.toBeEmpty()

    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
    }, workspace)
    await page.evaluate(async () => {
      await window.openpi.pickWorkspace()
    })

    const composer = page.locator('textarea').first()
    await expect(composer).toBeVisible({ timeout: 60_000 })

    // 1. Settings -> Tools & MCP Manager (+ Add server -> Save -> Remove)
    await page.locator('nav.app-rail button[aria-label="Settings"]').click()
    await page.locator('button.customizations-tab[data-tab="extensions"]').click()
    await expect(page.getByRole('button', { name: 'Add server' })).toBeVisible({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Add server' }).click()
    await page.locator('input[placeholder="e.g. github"]').fill('e2e-demo')
    await page.locator('input[placeholder="e.g. npx"]').fill('echo')
    await page.getByRole('button', { name: 'Save server' }).click()
    await expect(page.locator('.mcp-server-name', { hasText: 'e2e-demo' })).toBeVisible({
      timeout: 15_000,
    })
    expect(fs.readFileSync(path.join(agentDir, 'mcp.json'), 'utf8')).toContain('e2e-demo')
    await page.locator('button[aria-label="Remove e2e-demo"]').click()
    await page.getByRole('button', { name: 'Confirm' }).click()
    await expect(page.locator('.mcp-server-name', { hasText: 'e2e-demo' })).toHaveCount(0, {
      timeout: 15_000,
    })

    // 2. Settings -> Models -> Orchestrator Settings (configure Executor = Stub Executor) & Subagent Models
    await page.locator('button.customizations-tab[data-tab="models"]').click()
    await expect(
      page.locator('.osp-section-head', { hasText: 'Orchestrator Settings' })
    ).toBeVisible({
      timeout: 15_000,
    })
    await expect(page.locator('.osp-section-head', { hasText: 'Subagent Models' })).toBeVisible()
    await page
      .locator('button[aria-label="Orchestrator executor model and thinking level"]')
      .click()
    await page.locator('.mtp-item', { hasText: 'Stub Executor' }).click()
    await expect(
      page.locator('button[aria-label="Orchestrator executor model and thinking level"]')
    ).toContainText('Stub Executor')
    await expect
      .poll(() => fs.readFileSync(path.join(agentDir, 'settings.json'), 'utf8'), {
        timeout: 10_000,
      })
      .toContain('stub-executor')
    await page.locator('.customizations-modal').focus()
    await page.keyboard.press('Escape')
    await expect(page.locator('.customizations-modal')).toBeHidden({ timeout: 10_000 })

    // 3. Unified Model Picker -> Orchestrator submenu filter + activation -> exit_plan_mode handoff
    const modelBtn = page.locator('button[title="Select model"]')
    await expect(modelBtn).toBeVisible({ timeout: 15_000 })
    await modelBtn.click()
    const orchRow = page.locator('.composer-orch-row')
    await expect(orchRow).toBeVisible({ timeout: 10_000 })
    await orchRow.focus()
    await page.keyboard.press('ArrowRight')
    const orchSearch = page.locator('input[aria-label="Filter orchestrator models"]')
    await expect(orchSearch).toBeVisible({ timeout: 10_000 })
    await orchSearch.fill('Planner')
    await page.locator('.composer-orch-submenu-list button', { hasText: 'Stub Planner' }).click()

    await expect(page.locator('.composer-orch-phase-pill')).toContainText('Orchestrator', {
      timeout: 10_000,
    })

    await composer.fill('Run the orchestrator E2E handoff test.')
    await composer.press('Enter')

    // 3b. Planner calls `ask_question`: verify <AskQuestionDock> layout & Escape collapse (no abort).
    const dock1 = page.locator('section[aria-label="Agent question"]')
    await expect(dock1).toBeVisible({ timeout: 30_000 })
    await expect(dock1).toContainText('Which delivery format?')
    await expect(dock1.locator('.ask-dock-recommended')).toHaveText('Recommended')
    const [dockBox, composerBox] = await Promise.all([dock1.boundingBox(), composer.boundingBox()])
    expect(dockBox).not.toBeNull()
    expect(composerBox).not.toBeNull()
    if (dockBox && composerBox) {
      expect(dockBox.y + dockBox.height).toBeLessThanOrEqual(composerBox.y + 4)
      expect(dockBox.height).toBeLessThanOrEqual(420)
      expect(dockBox.y).toBeGreaterThanOrEqual(0)
    }
    await dock1.focus()
    await page.keyboard.press('Escape')
    const expandBtn = dock1.locator('button[aria-label="Expand question"]')
    await expect(expandBtn).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('.error-toast')).toHaveCount(0)
    await expandBtn.click()
    await expect(dock1.getByText('Concise token')).toBeVisible()

    // 3c. Real Electron restart: `ask_question` stays parked, suppressed on deferred screen, rehydrates on open.
    await app.close()
    app = undefined
    app = await launchOpenPi(userDataDir, home)
    const page2 = await app.firstWindow()
    await page2.setViewportSize({ width: 1280, height: 800 })
    await expect(page2.locator('#root')).not.toBeEmpty()
    const sessionRow = page2.locator('.sidebar-session-open').first()
    await expect(sessionRow).toBeVisible({ timeout: 30_000 })
    await expect(page2.locator('section[aria-label="Agent question"]')).toHaveCount(0)
    await sessionRow.click()

    const dock2 = page2.locator('section[aria-label="Agent question"]')
    await expect(dock2).toBeVisible({ timeout: 30_000 })
    await dock2.getByText('Concise token').click()
    await dock2.getByRole('button', { name: /Submit/i }).click()

    await expect(page2.locator('.message-list')).toContainText(COMPLETION_TOKEN, {
      timeout: 60_000,
    })
    expect(stub.requests.length).toBeGreaterThanOrEqual(3)
    expect(stub.requests[0]?.model).toBe('stub-planner')
    expect(stub.requests[0]?.toolResultCount).toBe(0)
    expect(stub.requests[1]?.model).toBe('stub-planner')
    expect(stub.requests[1]?.toolResultCount).toBe(1)
    expect(stub.requests[1]?.rawBody).toContain('A1: (Recommended) Concise token')
    expect(stub.requests[2]?.model).toBe('stub-executor')
    expect(stub.requests[2]?.toolResultCount).toBe(2)
    await expect(page2.locator('.message-list')).not.toContainText('openpi.orchestrator.review')

    // 4. Fork v2 -> Overview starts hidden so Fork button is unobstructed -> Forked from banner
    await expect(page2.locator('.overview-float-card')).toHaveCount(0)
    const firstUserMsg = page2.locator('.user-msg-stack').first()
    await firstUserMsg.hover()
    await firstUserMsg.locator('button[title="Fork conversation from here"]').click()
    await expect(page2.locator('nav.forked-from-banner')).toContainText('Forked from', {
      timeout: 20_000,
    })

    // 5. Side Question Composer UI parity
    if (!(await page2.locator('.overview-float-card').isVisible())) {
      await page2.getByRole('button', { name: 'Toggle Overview Panel' }).click()
    }
    await page2.locator('.rp-overview-item', { hasText: 'Side Question' }).click()
    await expect(page2.locator('.side-question .composer-box.side-question-box')).toBeVisible({
      timeout: 10_000,
    })
    await expect(page2.locator('textarea[aria-label="Side question input"]')).toBeVisible()
    await page2.locator('button[aria-label="Attach workspace file"]').click()
    await expect(page2.locator('input[aria-label="Filter files to attach"]')).toBeVisible({
      timeout: 10_000,
    })

    test.info().annotations.push({ type: GATE_WITNESS_TYPE, description: GATE_WITNESS })
  } finally {
    await app?.close()
    await stub?.close()
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
