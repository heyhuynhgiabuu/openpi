import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron as electron, expect, test } from '@playwright/test'

/**
 * The gate condition Phase 8 has been waiting on: a real session, driven through the real renderer,
 * on the durable runtime.
 *
 * Everything here is shipped code — Electron main, the sidecar child, pi-durable's harness, its
 * store, the JSONL export — and the assertions are on what the user sees plus what was written to
 * disk. No model is called: the turn is a shell command, which runs without one.
 *
 * What that covers: preference routing, the cutover decision, harness open, session start, the
 * command path and the export. A prompt turn through the model, where the agent loop actually runs,
 * is the sibling `durablePrompt.spec.ts`.
 *
 * Two things this pins that unit tests could not:
 *
 * - the runtime preference actually reaches the sidecar through the app's own preference channel and
 *   the gate admits it (a `[runtime] staying on the Pi SDK path` warning would appear in the output
 *   pane if it did not), and
 * - the durable store is created and the session is exported in the SDK's JSONL shape with the
 *   `openpi.durable` stamp, so the sidebar can reopen it.
 *
 * The gate is open (see `WIRED_DURABLE_CAPABILITIES`), so this spec is the witness that an opted-in
 * session really runs on this runtime end to end. It is skipped unless `OPENPI_E2E_DURABLE=1`.
 *
 * The run sandboxes `HOME`, so it seeds one dummy provider key of its own: the shell turn never
 * calls a model, but a session cannot start without one that could. The developer's environment is
 * inherited (its keys and `OPENPI_AGENT_DIR` come along), which is why the seeded key makes the
 * result the same everywhere rather than relying on it.
 */

/**
 * The shell command is typed as `echo DURABLE_E2E_$(echo MARKER)`, so the composer's echo of the
 * command does not contain `DURABLE_E2E_MARKER` literally — only the command's output does. Without
 * that, the message list would match the echoed command and the assertion would pass before the
 * shell had run at all.
 */
const marker = 'DURABLE_E2E_MARKER'
/**
 * Written into the JSON report as the test body's last act, so a run that returns early is not
 * indistinguishable from one that did the work. Pinned by `tests/ciDurableGate.test.ts` and
 * required by `scripts/assertGateRan.mjs`; change one and both must change.
 */
const GATE_WITNESS_TYPE = 'gate-body-completed'
const GATE_WITNESS = 'durable-shell-turn'
const command = 'echo DURABLE_E2E_$(echo MARKER)'

test('drives a shell turn through the renderer on the durable runtime', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual run: set OPENPI_E2E_DURABLE=1 (this drives a real renderer session)'
  )

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-durable-e2e-'))
  // `os.tmpdir()` is a symlink on macOS; the app authorizes a workspace by real path, so the
  // dialog result must be the resolved one or trust and session start both fail.
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-ws-')))
  const home = path.join(profile, 'home')
  fs.mkdirSync(home, { recursive: true })

  test.setTimeout(120_000)
  // `SessionManager.create` honours PI_CODING_AGENT_DIR; inheriting it would put the export outside
  // the sandbox and this test would look in the wrong place.
  const { PI_CODING_AGENT_DIR: _ignoredAgentDir, ...inheritedEnv } = process.env
  // Declared outside `try` so a failed launch still cleans up both directories.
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
        // Self-contained: the sandboxed HOME has no auth.json, and nothing copies the developer's
        // in, so without a key the session would have no model to start with. The turn never calls
        // a model.
        ANTHROPIC_API_KEY: 'openpi-e2e-unused',
      },
    })

    const page = await app.firstWindow()
    await expect(page.locator('#root')).not.toBeEmpty()

    // The real workspace dialog, answered by the harness — the same path a user's click takes.
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, workspace)

    // Fresh profile has no stored preference; Phase 8.3 default routes it to durable automatically.
    expect(await page.evaluate(() => window.openpi.getPref('agent.runtime'))).toBeNull()

    await page.evaluate(async () => {
      await window.openpi.pickWorkspace()
    })

    // Measured: with the model fallback reverted, the spec fails right here — the composer never
    // appears because a failed start tears the workspace down. It is not proof on its own, though:
    // the composer can render without a session behind it, so the marker below is the real check.
    const composer = page.locator('textarea').first()
    // Generous first wait: a cold Electron launch plus sidecar spawn on CI takes far longer than a
    // warm machine, and one local run failed here before the app was ready.
    await expect(composer).toBeVisible({ timeout: 60_000 })

    // Nothing may have fallen back to the SDK path.
    const output = await page.evaluate(() => window.openpi.getOutputBuffer())
    const fallback = output.filter((line) => line.text.includes('staying on the Pi SDK path'))
    expect(fallback).toEqual([])

    // Shell mode runs without a model, so the turn proves the wiring, not a provider.
    await composer.click()
    await page.keyboard.press('Shift+Meta+X')
    await expect(composer).toHaveAttribute('placeholder', 'Enter shell command…')
    await composer.fill(command)
    await composer.press('Enter')

    // The shell card renders collapsed by default (`expandShellToolParts: false`); the chevron
    // appears only once output has arrived and streaming has finished, then expanding reveals it.
    const shellHeader = page.locator('.message-list .tool-ran-header').first()
    await expect(shellHeader.locator('.tool-chevron')).toBeVisible({ timeout: 30_000 })
    await shellHeader.click()
    await expect(page.locator('.message-list')).toContainText(marker, { timeout: 30_000 })

    // Stage 3.3: default durable mode runs directly in Electron Main with ZERO sidecar processes.
    const diagnostics = await page.evaluate(() => window.openpi.getDiagnosticsBundle())
    expect(diagnostics.sidecar.hostCreated).toBe(false)
    expect(diagnostics.sidecar.activeSession).toBe(true)

    // Unified openpi.sqlite holds both `pi_entries` and durable `sessions` rows; no legacy per-session durable/ dir.
    const agentDir = path.join(home, '.pi', 'agent')
    expect(fs.existsSync(path.join(agentDir, 'durable'))).toBe(false)

    const dbPath = path.join(profile, 'user-data', 'openpi.sqlite')
    const queryPersistedMarker = (): { hasMarker: boolean; durableSessions: number } => {
      if (!fs.existsSync(dbPath)) return { hasMarker: false, durableSessions: 0 }
      const db = new DatabaseSync(dbPath, { readOnly: true })
      const entryRow = db
        .prepare('SELECT count(*) AS cnt FROM pi_entries WHERE record LIKE ?')
        .get(`%${marker}%`) as { cnt: number } | undefined
      const sessionRow = db
        .prepare(
          'SELECT count(*) AS cnt FROM sessions WHERE durable_conversation_id IS NOT NULL AND cwd = ?'
        )
        .get(workspace) as { cnt: number } | undefined
      db.close()
      return {
        hasMarker: Number(entryRow?.cnt ?? 0) > 0,
        durableSessions: Number(sessionRow?.cnt ?? 0),
      }
    }
    await expect
      .poll(() => queryPersistedMarker(), { timeout: 30_000 })
      .toEqual({ hasMarker: true, durableSessions: 1 })
    // Proof that this body reached its end. Playwright reports an early `return` as a pass, so
    // its counters cannot tell "the gate ran" from "the gate returned early" -- but this
    // annotation is only written if the line above is reached. scripts/assertGateRan.mjs
    // requires it, which is what makes an early return fail the step instead of passing it.
    test.info().annotations.push({ type: GATE_WITNESS_TYPE, description: GATE_WITNESS })
  } finally {
    await app?.close()
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
