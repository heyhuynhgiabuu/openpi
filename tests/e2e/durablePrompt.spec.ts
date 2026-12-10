import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron as electron, expect, test } from '@playwright/test'
import { z } from 'zod'

/**
 * Gate condition 3: a **prompt turn through the model** on the durable runtime, driven through the
 * real renderer.
 *
 * The shell-turn spec next door (`durableGate.spec.ts`) covers preference routing, harness open, the
 * command path and the export, but never enters the agent loop. This one does: a prompt is typed
 * into the composer, a real model answers, and the answer is asserted on screen and in the export.
 *
 * ## The model
 *
 * `electron/pi/durable/providers.ts` excludes project-local extensions on the durable runtime
 * (`projectTrusted: false`), so the project-extension trick the `shippedPath*` suites use on the
 * SDK path cannot register a provider here, and production `durableHost.ts` never passes
 * `registerProviders` (that seam is for unit tests). The supported route is a provider declared in `models.json` over a
 * compatible endpoint, so the sandbox gets a copy of the `hive` provider and `settings.json` pins it
 * as the default. `HIVE_API_KEY` comes from the environment and is never written to disk.
 *
 * This spec therefore calls a real endpoint: it is a manual, local run, never CI.
 *
 * ## Why the token is not in the prompt
 *
 * A turn that fails still stores an assistant message (`stopReason: 'error'`,
 * `pi-durable/dist/harness/generation.js`), and both the composer and the JSONL carry the user's
 * prompt verbatim. Asserting on a token that appears in the prompt would therefore pass with no
 * model answer at all — the mistake `durableGate.spec.ts` avoids with `$(echo MARKER)`. So the model
 * is asked to *assemble* the token from two pieces that never appear joined, and the export is
 * checked structurally: an assistant entry that stopped cleanly and contains the joined token.
 *
 * Guarded by `OPENPI_E2E_DURABLE=1` like the shell-turn spec, because it drives a real renderer and
 * calls a real model, so it is a manual run and never part of CI.
 */

const provider = 'hive'
const modelId = 'deepseek-ai/deepseek-v4.1-flash-1017'
/** What the UI shows: it renders the model's display name, not its id. */
const modelName = 'DeepSeek 4.1 Flash 1017'
/** Only the model produces this: the prompt supplies the halves separately, never the join. */
const token = 'DURABLE_E2E_OK'
const prompt = "Join 'DURABLE_E2E_' and 'OK' with no separator and reply with only that string."

/** One durable `pi_entries.record` row, as far as this spec needs to inspect it. */
const entryRecordSchema = z.object({
  kind: z.string(),
  model: z.array(z.record(z.unknown())).optional(),
})

const assistantMsgSchema = z.object({
  role: z.literal('assistant'),
  stopReason: z.string(),
  content: z.array(z.object({ type: z.string() }).passthrough()),
})

const userMsgSchema = z.object({
  role: z.literal('user'),
  content: z.unknown(),
})

const entryRowSchema = z.object({ record: z.string() })
const countRowSchema = z.object({ cnt: z.union([z.number(), z.bigint()]) })

function queryDurableMessages(dbPath: string): {
  assistant: { text: string; stopReason: string }[]
  user: string[]
  durableSessions: number
} {
  if (!fs.existsSync(dbPath)) return { assistant: [], user: [], durableSessions: 0 }
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const rawRows = db.prepare('SELECT record FROM pi_entries ORDER BY id ASC').all()
    const rawSessionRow = db
      .prepare('SELECT count(*) AS cnt FROM sessions WHERE durable_conversation_id IS NOT NULL')
      .get()
    const sessionRow = countRowSchema.safeParse(rawSessionRow)
    const assistant: { text: string; stopReason: string }[] = []
    const user: string[] = []
    for (const rawRow of rawRows) {
      const row = entryRowSchema.safeParse(rawRow)
      if (!row.success) continue
      const parsed = entryRecordSchema.safeParse(JSON.parse(row.data.record))
      if (!parsed.success || !parsed.data.model) continue
      for (const msg of parsed.data.model) {
        const a = assistantMsgSchema.safeParse(msg)
        if (a.success) {
          const text = a.data.content
            .map((part) => ('text' in part ? String(part.text) : ''))
            .join('')
          assistant.push({ text, stopReason: a.data.stopReason })
          continue
        }
        const u = userMsgSchema.safeParse(msg)
        if (u.success) user.push(JSON.stringify(u.data.content))
      }
    }
    return {
      assistant,
      user,
      durableSessions: sessionRow.success ? Number(sessionRow.data.cnt) : 0,
    }
  } finally {
    db.close()
  }
}

/** The developer's `models.json` entry, validated rather than cast. */
const modelsFile = z.object({
  providers: z.record(
    z.object({
      baseUrl: z.string().optional(),
      api: z.string().optional(),
      apiKey: z.string().optional(),
      // Model entries are stripped to these fields. `thinkingLevelMap` is kept so the sandbox sends
      // the same request production does (it decides `reasoning_effort`); `headers` is deliberately
      // not admitted, so it cannot reach the sandbox at either level.
      models: z
        .array(
          z.object({
            id: z.string(),
            name: z.string().optional(),
            reasoning: z.boolean().optional(),
            input: z.array(z.string()).optional(),
            contextWindow: z.number().optional(),
            maxTokens: z.number().optional(),
            thinkingLevelMap: z.record(z.string().nullable()).optional(),
          })
        )
        .optional(),
    })
  ),
})

test('runs a prompt turn through the model on the durable runtime', async () => {
  test.skip(
    process.env.OPENPI_E2E_DURABLE !== '1',
    'manual run: set OPENPI_E2E_DURABLE=1 (this drives a real renderer session)'
  )
  // A real model round-trip on a cold Electron launch.
  test.setTimeout(180_000)
  if (!process.env.HIVE_API_KEY) throw new Error('HIVE_API_KEY must be set for this spec')

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-durable-prompt-'))
  // `os.tmpdir()` is a symlink on macOS and the app authorizes a workspace by real path.
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-ws-')))
  const home = path.join(profile, 'home')
  const agentDir = path.join(home, '.pi', 'agent')
  fs.mkdirSync(agentDir, { recursive: true })

  // Sandboxed HOME has no config, so copy the real provider definition and pin it as the default.
  // The key stays an `$HIVE_API_KEY` reference: refuse to copy a literal secret to the sandbox.
  const realModels = path.join(os.homedir(), '.pi', 'agent', 'models.json')
  const parsed = modelsFile.parse(JSON.parse(fs.readFileSync(realModels, 'utf8')))
  const hive = parsed.providers[provider]
  if (!hive) throw new Error(`no ${provider} provider in ${realModels}`)
  if (hive.apiKey?.startsWith('$') === false) {
    throw new Error(`${provider} in ${realModels} has a literal apiKey; refuse to copy a secret`)
  }
  // The schema above admits only these fields, so provider- or model-level `headers` (where a
  // secret could also live) cannot reach the sandbox even if a developer's config grows one.
  fs.writeFileSync(
    path.join(agentDir, 'models.json'),
    JSON.stringify({ providers: { [provider]: hive } }, null, 2)
  )
  fs.writeFileSync(
    path.join(agentDir, 'settings.json'),
    JSON.stringify({ defaultProvider: provider, defaultModel: modelId }, null, 2)
  )

  const {
    PI_CODING_AGENT_DIR: _agentDir,
    OPENPI_AGENT_DIR: _openpiDir,
    ...inheritedEnv
  } = process.env
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${path.join(profile, 'user-data')}`],
      env: {
        ...inheritedEnv,
        HOME: home,
        USERPROFILE: home,
        OPENPI_DISABLE_AUTO_UPDATE: '1',
        PI_SKIP_VERSION_CHECK: '1',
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

    const composer = page.locator('textarea').first()
    await expect(composer).toBeVisible({ timeout: 60_000 })

    // Nothing may have fallen back to the SDK path, and the pinned model must be the one in use.
    const output = await page.evaluate(() => window.openpi.getOutputBuffer())
    expect(output.filter((line) => line.text.includes('staying on the Pi SDK path'))).toEqual([])
    expect(await page.evaluate(() => document.body.innerText)).toContain(modelName)

    // The prompt turn: this is what the shell spec cannot cover.
    await composer.fill(prompt)
    await composer.press('Enter')
    await expect(page.locator('.message-list')).toContainText(token, { timeout: 120_000 })

    // Advisory only: this line is logged after `harness.prompt()` returns (durableSend.ts:60), so
    // it races the render above and does not decide the result. A model error fails the answer
    // assertion first; this is here to make such a failure easier to read in the report.
    const after = await page.evaluate(() => window.openpi.getOutputBuffer())
    expect(after.filter((line) => line.text.includes('run ended without an answer'))).toEqual([])

    // And it is recorded in unified openpi.sqlite (`pi_entries` + `sessions`), not just shown in DOM.
    const dbPath = path.join(profile, 'user-data', 'openpi.sqlite')
    await expect
      .poll(() => queryDurableMessages(dbPath).assistant.length, { timeout: 60_000 })
      .toBeGreaterThan(0)
    const persisted = queryDurableMessages(dbPath)
    expect(persisted.durableSessions).toBeGreaterThanOrEqual(1)

    // The decisive assertions: an assistant entry that stopped cleanly and carries the token the
    // model assembled. A failed call stops with 'error' and carries no answer.
    expect(persisted.assistant.filter((entry) => entry.stopReason === 'error')).toEqual([])
    expect(
      persisted.assistant.filter(
        (entry) => entry.stopReason === 'stop' && entry.text.includes(token)
      )
    ).not.toHaveLength(0)
    // The user's own words never contain the joined token, so nothing above can pass on an echo.
    expect(persisted.user.length).toBeGreaterThan(0)
    expect(persisted.user.filter((text) => text.includes(token))).toEqual([])
  } finally {
    await app?.close()
    fs.rmSync(profile, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})
