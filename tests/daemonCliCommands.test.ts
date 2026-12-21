import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseDaemonCliArgs } from '../daemon/cliArgs'
import { runAuthCommand, runKeyInitCommand, runWorkspaceAddCommand } from '../daemon/cliCommands'
import { isAesGcmEnvelope } from '../daemon/credentialCipher'
import { acquireDaemonLock } from '../daemon/lock'
import { validateLocalWorkspacePath } from '../daemon/workspaceGuard'
import { openUnifiedDatabase } from '../electron/services/unifiedDb'
import {
  AUTH_DISCONNECTED_PREF_KEY,
  readDisconnectedProviders,
} from '../electron/session/durableAuthSync'
import { SessionIndexStore } from '../electron/session/sessionIndex'

const dirs: string[] = []

function makeDir(prefix = 'openpi-cli-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('daemon/workspaceGuard', () => {
  it('canonicalizes valid directories and rejects root, dataDir, ssh keys, and non-directories', () => {
    const dataDir = makeDir('openpi-wg-data-')
    const wsDir = makeDir('openpi-wg-ws-')
    const nested = path.join(dataDir, 'sub-ws')
    const dotDotNamed = path.join(dataDir, '..secret')
    fs.mkdirSync(nested)
    fs.mkdirSync(dotDotNamed)
    const filePath = path.join(wsDir, 'file.txt')
    fs.writeFileSync(filePath, 'x')

    const expected = fs.realpathSync.native(wsDir)
    expect(validateLocalWorkspacePath(wsDir, dataDir)).toBe(expected)
    expect(() => validateLocalWorkspacePath(path.parse(wsDir).root, dataDir)).toThrow(/root/)
    expect(() => validateLocalWorkspacePath(dataDir, dataDir)).toThrow(/OPENPI_DATA_DIR/)
    expect(() => validateLocalWorkspacePath(nested, dataDir)).toThrow(/OPENPI_DATA_DIR/)
    expect(() => validateLocalWorkspacePath(dotDotNamed, dataDir)).toThrow(/OPENPI_DATA_DIR/)
    expect(() => validateLocalWorkspacePath('bad\u0000path', dataDir)).toThrow(/control/)
    expect(() => validateLocalWorkspacePath('ssh://host/repo', dataDir)).toThrow(/ssh:/)
    expect(() => validateLocalWorkspacePath(filePath, dataDir)).toThrow(/directory/)
    if (process.platform !== 'win32') {
      const escapeLink = path.join(wsDir, 'escape-to-data')
      fs.symlinkSync(nested, escapeLink)
      expect(() => validateLocalWorkspacePath(escapeLink, dataDir)).toThrow(/OPENPI_DATA_DIR/)
    }
  })
})

describe('daemon/cliCommands', () => {
  it('key init writes a 0600 64-hex file, never prints key bytes, and refuses overwrite or symlink', () => {
    const dataDir = makeDir()
    const out: string[] = []
    const keyPath = runKeyInitCommand(['--data-dir', dataDir], {
      env: { HOME: dataDir },
      stdout: (line) => out.push(line),
    })
    const content = fs.readFileSync(keyPath, 'utf8').trim()
    expect(content).toMatch(/^[0-9a-f]{64}$/)
    expect(out.join('\n')).not.toContain(content)
    if (process.platform !== 'win32') {
      expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600)
    }
    expect(() => runKeyInitCommand(['--key-file', keyPath], { env: { HOME: dataDir } })).toThrow(
      /overwrite/
    )
    if (process.platform !== 'win32') {
      const target = path.join(dataDir, 'target.key')
      const link = path.join(dataDir, 'link.key')
      fs.writeFileSync(target, 'existing')
      fs.symlinkSync(target, link)
      expect(() => runKeyInitCommand(['--key-file', link], { env: { HOME: dataDir } })).toThrow(
        /overwrite/
      )
    }
  })

  it('auth set-key reads stdin only, encrypts in SQLite, clears disconnected pref, and respects daemon.lock', async () => {
    const dataDir = makeDir()
    const keyPath = runKeyInitCommand(['--data-dir', dataDir], {
      env: { HOME: dataDir },
      stdout: () => undefined,
    })
    const env = { HOME: dataDir, OPENPI_DATA_DIR: dataDir, OPENPI_KEY_FILE: keyPath }

    // Rejects argv secret and empty stdin.
    await expect(
      runAuthCommand('set-key', ['openai', 'sk-leaked-in-argv'], {
        env,
        readStdin: async () => 'sk-valid',
      })
    ).rejects.toThrow(/Usage/)
    await expect(
      runAuthCommand('set-key', ['openai'], { env, readStdin: async () => '   \n' })
    ).rejects.toThrow(/non-empty/)
    await expect(
      runAuthCommand('set-key', ['openai'], { env, readStdin: async () => 'sk-bad\u0007' })
    ).rejects.toThrow(/control/)
    await expect(
      runAuthCommand('set-key', ['openai'], { env, readStdin: async () => 'x'.repeat(4097) })
    ).rejects.toThrow(/4096/)
    await expect(
      runAuthCommand('set-key', ['openai'], {
        env: { HOME: dataDir, OPENPI_DATA_DIR: dataDir },
        readStdin: async () => 'sk-valid',
      })
    ).rejects.toThrow(/OPENPI_KEY_FILE=/)

    // Seed disconnected pref so we verify set-key clears it.
    const preDb = await openUnifiedDatabase(path.join(dataDir, 'openpi.sqlite'))
    const preIndex = await SessionIndexStore.open(preDb.db)
    await preIndex.setPref(AUTH_DISCONNECTED_PREF_KEY, JSON.stringify(['openai']))
    await preDb.close()

    // Lock conflict refuses offline auth commands.
    const live = acquireDaemonLock(dataDir, { version: '0.11.1' })
    try {
      await expect(
        runAuthCommand('set-key', ['openai'], { env, readStdin: async () => 'sk-secret-value\n' })
      ).rejects.toThrow(/already using/)
      await expect(runAuthCommand('list', [], { env })).rejects.toThrow(/already using/)
    } finally {
      live.release()
    }

    const secret = 'sk-super-secret-value-123'
    const out: string[] = []
    await runAuthCommand('set-key', ['openai'], {
      env,
      readStdin: async () => `${secret}\n`,
      stdout: (line) => out.push(line),
    })
    expect(out.join('\n')).not.toContain(secret)

    const verifyDb = await openUnifiedDatabase(path.join(dataDir, 'openpi.sqlite'))
    try {
      const row = await verifyDb.db.get<{ payload: Uint8Array }>(
        'SELECT payload FROM provider_credentials WHERE provider_id = ?',
        'openai'
      )
      expect(row).toBeDefined()
      const blob = Buffer.from(row?.payload ?? [])
      expect(isAesGcmEnvelope(blob)).toBe(true)
      expect(blob.toString('utf8')).not.toContain(secret)
      const idx = await SessionIndexStore.open(verifyDb.db)
      expect(readDisconnectedProviders(idx).has('openai')).toBe(false)
    } finally {
      await verifyDb.close()
    }

    const listOut: string[] = []
    await runAuthCommand('list', [], { env, stdout: (line) => listOut.push(line) })
    expect(listOut.join('\n')).not.toContain(secret)
    expect(JSON.parse(listOut[0]).providers.some((p: { id: string }) => p.id === 'openai')).toBe(
      true
    )
  })

  it('auth import respects overwrite, emits OAuth warning, and leaves auth.json untouched', async () => {
    const dataDir = makeDir()
    const keyPath = runKeyInitCommand(['--data-dir', dataDir], {
      env: { HOME: dataDir },
      stdout: () => undefined,
    })
    const agentDir = path.join(dataDir, '.pi', 'agent')
    fs.mkdirSync(agentDir, { recursive: true })
    const authJson = JSON.stringify({
      anthropic: {
        type: 'oauth',
        access: 'tok-access',
        refresh: 'tok-refresh',
        expires: Date.now() + 60_000,
      },
    })
    const authPath = path.join(agentDir, 'auth.json')
    fs.writeFileSync(authPath, authJson)
    const env = { HOME: dataDir, OPENPI_DATA_DIR: dataDir, OPENPI_KEY_FILE: keyPath }

    const out: string[] = []
    const err: string[] = []
    await runAuthCommand('import', [], {
      env,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    })
    expect(fs.readFileSync(authPath, 'utf8')).toBe(authJson)
    expect(err.join('\n')).toMatch(/CLI pi sessions/i)
    expect(out.join('\n')).not.toContain('tok-access')
    expect(JSON.parse(out[0]).imported).toEqual(['anthropic'])

    const secondOut: string[] = []
    await runAuthCommand('import', [], { env, stdout: (line) => secondOut.push(line) })
    expect(JSON.parse(secondOut[0]).skipped).toEqual(['anthropic'])

    const overwriteOut: string[] = []
    await runAuthCommand('import', ['--overwrite'], {
      env,
      stdout: (line) => overwriteOut.push(line),
    })
    expect(JSON.parse(overwriteOut[0]).imported).toEqual(['anthropic'])
  })

  it('workspace add enforces daemon.lock and registers canonical local directory', async () => {
    const dataDir = makeDir()
    const wsDir = makeDir('openpi-cli-ws-')
    const env = { HOME: dataDir, OPENPI_DATA_DIR: dataDir }
    const live = acquireDaemonLock(dataDir, { version: '0.11.1' })
    try {
      await expect(runWorkspaceAddCommand([wsDir], { env })).rejects.toThrow(/already using/)
    } finally {
      live.release()
    }
    const added = await runWorkspaceAddCommand([wsDir], { env, stdout: () => undefined })
    expect(added).toBe(fs.realpathSync.native(wsDir))
  })

  it('parses --shell-dir, --no-shell, and repeatable --workspace flags without registering SIGUSR1', () => {
    expect(parseDaemonCliArgs([]).ui).toBe('renderer')
    expect(parseDaemonCliArgs(['--ui', 'pwa']).ui).toBe('pwa')
    expect(parseDaemonCliArgs(['--ui', 'renderer', '--web-dir', '/tmp/renderer'])).toMatchObject({
      ui: 'renderer',
      webDir: '/tmp/renderer',
    })
    const parsed = parseDaemonCliArgs([
      '--shell-dir',
      '/tmp/pwa',
      '--workspace',
      '/tmp/a',
      '--workspace',
      '/tmp/b',
    ])
    expect(parsed.ui).toBe('pwa')
    expect(parsed.shellDir).toBe('/tmp/pwa')
    expect(parsed.noShell).toBe(false)
    expect(parsed.workspaces).toEqual(['/tmp/a', '/tmp/b'])
    expect(parseDaemonCliArgs(['--no-shell']).noShell).toBe(true)
    const cliSource = fs.readFileSync(path.resolve('daemon/cli.ts'), 'utf8')
    expect(cliSource).not.toMatch(/process\.(?:on|once)\(\s*['"]SIGUSR1['"]/)
    expect(cliSource).toMatch(/process\.on\(\s*['"]SIGUSR2['"]/)
  })
})
