import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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

function legacyJsonl(cwd: string): string {
  const usage = {
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 2,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  }
  return [
    { type: 'session', version: 3, id: 'sess-e2e', timestamp: '2026-01-01T00:00:00Z', cwd },
    {
      type: 'message',
      id: 'm1',
      parentId: null,
      timestamp: '2026-01-01T00:00:01Z',
      message: { role: 'user', content: 'legacy hello' },
    },
    {
      type: 'message',
      id: 'm2',
      parentId: 'm1',
      timestamp: '2026-01-01T00:00:02Z',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'legacy reply' }],
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        usage,
        stopReason: 'stop',
      },
    },
  ]
    .map((line) => JSON.stringify(line))
    .join('\n')
}

test('opening the same JSONL file twice reopens one conversation', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual/CI run: set OPENPI_E2E_DURABLE=1 (drives real Electron JSONL import)'
  )
  test.setTimeout(120_000)

  const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-jsonl-e2e-')))
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-jsonl-ws-')))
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
    await readyAfter(page, () =>
      page.evaluate((ws) => window.openpi.newSession(ws, 'local'), workspace)
    )

    // Written after startup, so the one-time migration has not imported it.
    const sessionsDir = path.join(home, '.pi', 'agent', 'sessions', 'legacy')
    fs.mkdirSync(sessionsDir, { recursive: true })
    const jsonl = path.join(sessionsDir, 'legacy.jsonl')
    fs.writeFileSync(jsonl, legacyJsonl(workspace), 'utf-8')

    const first = await readyAfter(page, () =>
      page.evaluate((file) => window.openpi.openSession({ path: file }), jsonl)
    )
    expect(first).toMatch(/^durable:\/\//)
    const second = await readyAfter(page, () =>
      page.evaluate((file) => window.openpi.openSession({ path: file }), jsonl)
    )
    expect(second).toBe(first)

    const imported = await page.evaluate(async (ws) => {
      const sessions = await window.openpi.getSessions({ workspacePath: ws })
      return sessions.filter((s) => s.title === 'legacy hello').map((s) => s.path)
    }, workspace)
    expect(imported).toEqual([first])
  } finally {
    await app?.close().catch(() => {})
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
