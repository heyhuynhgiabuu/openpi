import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, type Page } from '@playwright/test'

export interface StartedDaemon {
  endpoint: string
  pairCode: string
}

export interface E2eDaemonFixture {
  root: string
  dataDir: string
  homeDir: string
  workspace: string
  endpoint: string
  pairCode: string
  cleanup: () => Promise<void>
}

export interface RuntimeTripwire {
  setAllow401: (allow: boolean) => void
  check: () => Promise<void>
}

const STRIPPED_ENV_KEYS = new Set([
  'COCA_DATA_DIR',
  'COCA_KEY_FILE',
  'COCA_MASTER_KEY',
  'OPENPI_DATA_DIR',
  'OPENPI_KEY_FILE',
  'OPENPI_MASTER_KEY',
])

export function buildCleanE2eEnv(overrides: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) {
    if (STRIPPED_ENV_KEYS.has(key) || /(?:API_KEY|TOKEN|SECRET|PASSWORD|COOKIE)$/i.test(key)) {
      delete env[key]
    }
  }
  return { ...env, ...overrides }
}

function seedAgentConfig(agentDir: string, baseUrl: string): void {
  fs.mkdirSync(agentDir, { recursive: true })
  fs.writeFileSync(
    path.join(agentDir, 'models.json'),
    JSON.stringify({
      providers: {
        e2e: {
          baseUrl,
          api: 'openai-completions',
          apiKey: '$OPENPI_E2E_STUB_KEY',
          models: [{ id: 'stub-model', name: 'Stub Model', reasoning: false }],
        },
      },
    })
  )
}

export function attachRuntimeTripwire(page: Page, label: string): RuntimeTripwire {
  const errors: string[] = []
  let allow401 = true
  page.on('pageerror', (err) => errors.push(`[${label}] pageerror: ${err.message}`))
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text()
      if (allow401 && /status of 401|Failed to load resource.*401/i.test(text)) return
      errors.push(`[${label}] console.error: ${text}`)
    }
  })
  return {
    setAllow401: (allow: boolean) => {
      allow401 = allow
    },
    check: async () => {
      expect(errors).toEqual([])
    },
  }
}

function waitForDaemon(child: ChildProcess): Promise<StartedDaemon> {
  return new Promise((resolve, reject) => {
    let pendingLine = ''
    let stdoutLog = ''
    let stderr = ''
    let endpoint: string | null = null
    let pairCode: string | null = null
    const timer = setTimeout(() => {
      reject(new Error(`Daemon startup timed out.\nstdout: ${stdoutLog}\nstderr: ${stderr}`))
    }, 15_000)
    const onData = (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      stdoutLog += text
      pendingLine += text
      const lines = pendingLine.split('\n')
      pendingLine = lines.pop() ?? ''
      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line.startsWith('{')) continue
        let parsed: Record<string, unknown>
        try {
          parsed = JSON.parse(line) as Record<string, unknown>
        } catch (err) {
          stderr += `\n[malformed-json-line] ${line}: ${String(err)}`
          continue
        }
        if (parsed.event === 'listening' && typeof parsed.endpoint === 'string') {
          endpoint = parsed.endpoint
        }
        if (parsed.event === 'pairing_code' && typeof parsed.code === 'string') {
          pairCode = parsed.code
        }
        if (endpoint && pairCode) {
          clearTimeout(timer)
          child.stdout?.off('data', onData)
          resolve({ endpoint, pairCode })
          return
        }
      }
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      reject(new Error(`Daemon exited early (${code ?? signal}).\nstderr: ${stderr}`))
    })
  })
}

async function stopDaemon(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  child.kill('SIGTERM')
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }, 5_000)
  await exited
  clearTimeout(timer)
}

export async function startE2eDaemon(modelBaseUrl: string): Promise<E2eDaemonFixture> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-web-e2e-')))
  const dataDir = path.join(root, 'data')
  const homeDir = path.join(root, 'home')
  const workspace = path.join(root, 'demo-repo')
  const keyFile = path.join(dataDir, 'master.key')
  let daemon: ChildProcess | undefined
  try {
    fs.mkdirSync(dataDir, { recursive: true })
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(workspace, { recursive: true })
    seedAgentConfig(path.join(homeDir, '.pi', 'agent'), modelBaseUrl)
    fs.writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 })
    fs.chmodSync(keyFile, 0o600)

    const daemonEnv = buildCleanE2eEnv({
      HOME: homeDir,
      USERPROFILE: homeDir,
      OPENPI_DATA_DIR: dataDir,
      OPENPI_KEY_FILE: keyFile,
      OPENPI_E2E_STUB_KEY: 'e2e-web-stub',
    })

    execFileSync(
      process.execPath,
      ['out/daemon/index.js', 'workspace', 'add', workspace, '--data-dir', dataDir],
      { env: daemonEnv, stdio: 'pipe', timeout: 15_000 }
    )

    daemon = spawn(
      process.execPath,
      [
        'out/daemon/index.js',
        '--data-dir',
        dataDir,
        '--port',
        '0',
        '--control-enabled',
        '--print-pair-code',
      ],
      { env: daemonEnv, stdio: ['ignore', 'pipe', 'pipe'] }
    )
    const started = await waitForDaemon(daemon)

    return {
      root,
      dataDir,
      homeDir,
      workspace,
      endpoint: started.endpoint,
      pairCode: started.pairCode,
      cleanup: async () => {
        await stopDaemon(daemon)
        fs.rmSync(root, { recursive: true, force: true })
      },
    }
  } catch (err) {
    await stopDaemon(daemon)
    fs.rmSync(root, { recursive: true, force: true })
    throw err
  }
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export async function pairAndOpenWorkspace(
  page: Page,
  endpoint: string,
  pairCode: string,
  workspaceName: string,
  options?: { skipGoto?: boolean; onWelcome?: (page: Page) => Promise<void> }
): Promise<string> {
  if (!options?.skipGoto) {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`${endpoint}/`, { waitUntil: 'domcontentloaded' })
  }
  await expect(page.getByRole('heading', { name: 'Connect to Coca Daemon' })).toBeVisible({
    timeout: 15_000,
  })
  await page.getByPlaceholder('000000').fill(pairCode)
  await page.getByRole('button', { name: 'Pair device' }).click()

  const openWsBtn = page.getByRole('button', { name: 'Open workspace' })
  await expect(openWsBtn).toBeVisible({ timeout: 20_000 })
  await options?.onWelcome?.(page)
  await openWsBtn.click()
  const wsDialog = page.getByRole('dialog', { name: 'Open registered workspace' })
  await expect(wsDialog).toBeVisible({ timeout: 10_000 })
  await wsDialog.getByRole('button', { name: new RegExp(escapeRegex(workspaceName)) }).click()
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('openpi:web:activeSession')))
    .toMatch(/^durable:\/\/[1-9]\d*$/)
  const sessionPath = await page.evaluate(() => sessionStorage.getItem('openpi:web:activeSession'))
  return sessionPath ?? ''
}
