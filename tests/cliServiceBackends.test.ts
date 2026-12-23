import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadInstalledService, type BackendCtx } from '../daemon/cli/serviceBackends'
import { LAUNCHD_LABEL, serviceLogPath } from '../daemon/cli/serviceFiles'
import { runServiceCommand } from '../daemon/cli/serviceOps'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeDarwinCtx(
  runner: BackendCtx['runner'],
  sleepLog: number[]
): { ctx: BackendCtx; out: string[]; err: string[] } {
  const out: string[] = []
  const err: string[] = []
  return {
    out,
    err,
    ctx: {
      platform: 'darwin',
      filePath: '/Users/test/Library/LaunchAgents/com.coca.daemon.plist',
      uid: 501,
      runner,
      sleepMs: (ms) => sleepLog.push(ms),
      writeOut: (line) => out.push(line),
      writeErr: (line) => err.push(line),
    },
  }
}

describe('loadInstalledService (darwin)', () => {
  it('bootstraps directly when service is not currently loaded', () => {
    const calls: string[] = []
    const sleepLog: number[] = []
    let loaded = false
    const { ctx, out, err } = makeDarwinCtx((cmd, args) => {
      calls.push(`${cmd} ${args.join(' ')}`)
      if (args[0] === 'list') return { ok: loaded, stdout: '', stderr: '' }
      if (args[0] === 'bootstrap') {
        loaded = true
        return { ok: true, stdout: '', stderr: '' }
      }
      return { ok: false, stdout: '', stderr: 'unexpected' }
    }, sleepLog)

    expect(loadInstalledService(ctx)).toBe(0)
    expect(calls.some((c) => c.startsWith('launchctl bootout'))).toBe(false)
    expect(sleepLog).toEqual([])
    expect(out).toEqual(['Started Coca background service (launchd).'])
    expect(err).toEqual([])
  })

  it('polls until bootout completes before calling bootstrap', () => {
    const calls: string[] = []
    const sleepLog: number[] = []
    let listCallsAfterBootout = 0
    let bootedOut = false
    let loaded = true
    const { ctx, out } = makeDarwinCtx((cmd, args) => {
      calls.push(`${cmd} ${args.join(' ')}`)
      if (args[0] === 'bootout') {
        bootedOut = true
        return { ok: true, stdout: '', stderr: '' }
      }
      if (args[0] === 'list') {
        if (bootedOut && loaded) {
          listCallsAfterBootout += 1
          if (listCallsAfterBootout >= 4) loaded = false
        }
        return { ok: loaded, stdout: '', stderr: '' }
      }
      if (args[0] === 'bootstrap') {
        expect(loaded).toBe(false)
        bootedOut = false
        loaded = true
        return { ok: true, stdout: '', stderr: '' }
      }
      return { ok: false, stdout: '', stderr: '' }
    }, sleepLog)

    expect(loadInstalledService(ctx)).toBe(0)
    expect(sleepLog).toEqual([100, 100, 100])
    expect(calls).toContain(`launchctl bootout gui/501/${LAUNCHD_LABEL}`)
    expect(out).toEqual(['Started Coca background service (launchd).'])
  })

  it('fails closed without calling load -w if bootout never unloads', () => {
    const calls: string[] = []
    const sleepLog: number[] = []
    const { ctx, out, err } = makeDarwinCtx((cmd, args) => {
      calls.push(`${cmd} ${args.join(' ')}`)
      if (args[0] === 'bootout') return { ok: false, stdout: '', stderr: 'busy' }
      return { ok: true, stdout: '', stderr: '' }
    }, sleepLog)

    expect(loadInstalledService(ctx)).toBe(1)
    expect(sleepLog).toHaveLength(25)
    expect(calls.some((c) => c.startsWith('launchctl load'))).toBe(false)
    expect(out).toEqual([])
    expect(err.join('\n')).toContain('Failed to unload existing LaunchAgent')
  })

  it('retries a transient bootstrap failure once and succeeds when loaded', () => {
    const sleepLog: number[] = []
    let bootstrapAttempts = 0
    let loaded = false
    const { ctx, out, err } = makeDarwinCtx((_cmd, args) => {
      if (args[0] === 'list') return { ok: loaded, stdout: '', stderr: '' }
      if (args[0] === 'bootstrap') {
        bootstrapAttempts += 1
        if (bootstrapAttempts === 1) return { ok: false, stdout: '', stderr: 'EIO' }
        loaded = true
        return { ok: true, stdout: '', stderr: '' }
      }
      return { ok: false, stdout: '', stderr: '' }
    }, sleepLog)

    expect(loadInstalledService(ctx)).toBe(0)
    expect(bootstrapAttempts).toBe(2)
    expect(sleepLog).toEqual([200])
    expect(out).toEqual(['Started Coca background service (launchd).'])
    expect(err).toEqual([])
  })

  it('fails closed when load -w exits 0 but launchctl list still reports not loaded', () => {
    const sleepLog: number[] = []
    const { ctx, out, err } = makeDarwinCtx((_cmd, args) => {
      if (args[0] === 'list') return { ok: false, stdout: '', stderr: '' }
      if (args[0] === 'bootstrap') return { ok: false, stdout: '', stderr: 'Bootstrap failed: 5' }
      if (args[0] === 'load') return { ok: true, stdout: '', stderr: '' }
      return { ok: false, stdout: '', stderr: '' }
    }, sleepLog)

    expect(loadInstalledService(ctx)).toBe(1)
    expect(out).toEqual([])
    expect(err.join('\n')).toContain('still not loaded')
    expect(err.join('\n')).toContain('Bootstrap failed: 5')
  })

  it.skipIf(process.platform === 'win32')(
    'does not rename-rotate Linux service logs during transitional states or bus errors',
    () => {
      const mk = (prefix: string) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        tempDirs.push(dir)
        return dir
      }
      const repo = mk('coca-svc-repo-')
      for (const name of ['cli', 'daemon']) {
        fs.mkdirSync(path.join(repo, 'out', name), { recursive: true })
        fs.writeFileSync(path.join(repo, 'out', name, 'index.js'), `// ${name}\n`)
      }
      const linuxHome = mk('coca-linux-home-')
      const linuxData = mk('coca-linux-data-')
      const keyPath = path.join(linuxData, 'master.key')
      fs.writeFileSync(keyPath, randomBytes(32).toString('hex'), { mode: 0o600 })
      fs.chmodSync(keyPath, 0o600)
      const cfgPath = path.join(linuxData, 'daemon.json')
      fs.writeFileSync(cfgPath, JSON.stringify({ keyFile: keyPath }), { mode: 0o600 })
      fs.chmodSync(cfgPath, 0o600)
      const linuxLog = serviceLogPath(linuxData)
      let isActiveOut = 'activating'
      const linuxOpts = {
        repoRoot: repo,
        homeDir: linuxHome,
        env: { HOME: linuxHome },
        platform: 'linux' as const,
        runner: (_cmd: string, args: readonly string[]) =>
          args.includes('is-active')
            ? { ok: false, stdout: isActiveOut, stderr: isActiveOut === '' ? 'bus error' : '' }
            : { ok: true, stdout: '', stderr: '' },
        stdout: () => {},
        stderr: () => {},
      }
      expect(runServiceCommand(['install', '--data-dir', linuxData], linuxOpts)).toBe(0)
      fs.truncateSync(linuxLog, 10 * 1024 * 1024 + 1)
      for (const state of ['activating', '']) {
        isActiveOut = state
        expect(runServiceCommand(['start', '--data-dir', linuxData], linuxOpts)).toBe(0)
        expect(fs.statSync(linuxLog).size).toBe(10 * 1024 * 1024 + 1)
        expect(fs.existsSync(`${linuxLog}.1`)).toBe(false)
      }
      isActiveOut = 'inactive'
      expect(runServiceCommand(['start', '--data-dir', linuxData], linuxOpts)).toBe(0)
      expect(fs.statSync(linuxLog).size).toBe(0)
      expect(fs.statSync(`${linuxLog}.1`).size).toBe(10 * 1024 * 1024 + 1)
    }
  )
})
