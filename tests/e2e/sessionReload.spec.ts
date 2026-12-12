import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { _electron as electron, expect, type Page, test } from '@playwright/test'

/** Session file of the next SESSION_READY that carries one, after running `trigger`. */
function readyAfter(page: Page, trigger: () => Promise<void>): Promise<string | null> {
  return Promise.all([
    page.evaluate(
      () =>
        new Promise<string | null>((resolve) => {
          const off = window.openpi.onSessionReady((payload) => {
            if (!payload.sessionFile) return
            off()
            resolve(payload.sessionFile)
          })
        })
    ),
    trigger(),
  ]).then(([file]) => file)
}

async function cwdOf(page: Page): Promise<string> {
  const result = await page.evaluate(() => window.openpi.bash('node -p "process.cwd()"', true))
  return result.output.trim()
}

test('reload and session switches keep the session attached and usable', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron reload and attach)'
  )
  test.setTimeout(120_000)

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-reload-e2e-'))
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-reload-ws-')))
  // A git repo with a commit is required for the worktree session below.
  execFileSync('git', ['init'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'reload-e2e@openpi.test'], {
    cwd: workspace,
    stdio: 'ignore',
  })
  execFileSync('git', ['config', 'user.name', 'OpenPi Reload E2E'], {
    cwd: workspace,
    stdio: 'ignore',
  })
  fs.writeFileSync(path.join(workspace, 'README.md'), '# reload e2e\n')
  execFileSync('git', ['add', 'README.md'], { cwd: workspace, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'seed'], { cwd: workspace, stdio: 'ignore' })
  const home = path.join(profile, 'home')
  fs.mkdirSync(home, { recursive: true })
  const { PI_CODING_AGENT_DIR: _agentDir, ...inheritedEnv } = process.env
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
    await expect(page.locator('#root')).not.toBeEmpty()
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, workspace)
    await page.evaluate(async () => {
      await window.openpi.pickWorkspace()
    })

    const first = await readyAfter(page, () =>
      page.evaluate((ws) => window.openpi.newSession(ws, 'local'), workspace)
    )
    expect(first).toMatch(/^durable:\/\//)
    expect(await cwdOf(page)).toBe(workspace)

    // A new durable session takes its title from the first prompt instead of
    // staying "Untitled session" (merged from durableTitle — same launch; the
    // turn fails on the dummy key but the prompt is stored as first message).
    const prompt = 'Plan the billing export refactor'
    const composer = page.locator('textarea').first()
    await composer.fill(prompt)
    await composer.press('Enter')
    const activeTab = page.locator('.topbar-tab.is-active .topbar-tab-label')
    await expect(activeTab).toHaveText(prompt, { timeout: 60_000 })

    // Reload re-attaches the same conversation.
    const reloaded = await readyAfter(page, () =>
      page.evaluate(() => window.openpi.reloadSession())
    )
    expect(reloaded).toBe(first)
    expect(await cwdOf(page)).toBe(workspace)

    // Switching to a second session and back attaches each in turn.
    const second = await readyAfter(page, () =>
      page.evaluate((ws) => window.openpi.newSession(ws, 'local'), workspace)
    )
    expect(second).not.toBe(first)
    const back = await readyAfter(page, () =>
      page.evaluate((file) => window.openpi.openSession({ path: file }), first ?? '')
    )
    expect(back).toBe(first)
    expect(await cwdOf(page)).toBe(workspace)
    await expect(page.locator('textarea').first()).toBeVisible()

    // A worktree session keeps running in its worktree after re-opens and a
    // reload (merged from worktreeCwd — same launch).
    const ready = await page.evaluate(
      (ws) =>
        new Promise<{ cwd: string; sessionFile: string | null }>((resolve, reject) => {
          const off = window.openpi.onSessionReady((payload) => {
            if (payload.rootCwd !== ws) return
            off()
            resolve({ cwd: payload.cwd, sessionFile: payload.sessionFile })
          })
          window.openpi.newSession(ws, 'worktree').catch(reject)
        }),
      workspace
    )
    const worktree = fs.realpathSync(ready.cwd)
    expect(worktree).not.toBe(workspace)
    expect(ready.sessionFile).toMatch(/^durable:\/\//)
    const worktreeSessionFile = ready.sessionFile ?? ''
    // The conversation view subscribes on open, which re-opens the conversation in main.
    await expect.poll(() => cwdOf(page), { timeout: 15_000 }).toBe(worktree)
    await page.evaluate(
      (file) => window.openpi.getSessionMessages(file, { limit: 10 }),
      worktreeSessionFile
    )
    expect(await cwdOf(page)).toBe(worktree)
    // Reload: the renderer's own restore leaves the session attached.
    await page.reload()
    await expect(page.locator('textarea').first()).toBeVisible({ timeout: 60_000 })
    await expect.poll(() => cwdOf(page), { timeout: 15_000 }).toBe(worktree)
    await page.evaluate(
      (file) => window.openpi.getSessionMessages(file, { limit: 10 }),
      worktreeSessionFile
    )
    expect(await cwdOf(page)).toBe(worktree)
  } finally {
    await app?.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
