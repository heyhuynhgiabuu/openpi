import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runDoctorCommand } from '../daemon/cli/doctorCommand'
import {
  checkAllowedOrigins,
  checkCfAccessConfig,
  checkCloudflared,
} from '../daemon/cli/doctorChecks'
import { buildOpenPiPaths } from '../daemon/cli/pathsCommand'
import { installServiceFiles } from '../daemon/cli/serviceInstall'
import { runStatusCommand } from '../daemon/cli/statusAndPair'
import { applyDaemonConfigSet, readDaemonConfig, writeDaemonConfig } from '../daemon/daemonConfig'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

describe('PR 3C daemonConfig, doctor checks, and service data-dir auto-detect', () => {
  it('validates paired cfAccessTeam/cfAccessAud and gives a clear CLI set hint', () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-cfcfg-')))
    tempDirs.push(root)
    expect(() => writeDaemonConfig(root, { cfAccessTeam: 'myteam' })).toThrow(/both/i)
    expect(() => writeDaemonConfig(root, { cfAccessAud: 'aud-1' })).toThrow(/both/i)
    expect(() => applyDaemonConfigSet({}, 'cfAccessTeam', 'myteam')).toThrow(/daemon\.json/i)
    writeDaemonConfig(root, { cfAccessTeam: 'MyTeam', cfAccessAud: 'aud-1' })
    expect(readDaemonConfig(root)).toEqual({
      cfAccessTeam: 'myteam.cloudflareaccess.com',
      cfAccessAud: 'aud-1',
    })
  })

  it('checks cloudflared, allowedOrigins, and cf_access without failing on optional tools', () => {
    const binDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-cfbin-')))
    tempDirs.push(binDir)
    const emptyRes = checkCloudflared({ PATH: binDir }, process.platform)
    expect(emptyRes.status).toBe('warn')

    const binName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
    const binPath = path.join(binDir, binName)
    fs.mkdirSync(binPath)
    expect(checkCloudflared({ PATH: binDir }, process.platform).status).toBe('warn')
    fs.rmdirSync(binPath)
    fs.writeFileSync(binPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    expect(checkCloudflared({ PATH: binDir }, process.platform).status).toBe('ok')

    expect(checkAllowedOrigins({ trustProxy: true }).status).toBe('warn')
    expect(
      checkAllowedOrigins({ trustProxy: true, allowedOrigins: ['http://plain.example.com'] }).status
    ).toBe('warn')
    expect(
      checkAllowedOrigins({ trustProxy: true, allowedOrigins: ['https://app.example.com'] }).status
    ).toBe('ok')

    expect(checkCfAccessConfig(null).status).toBe('ok')
    expect(
      checkCfAccessConfig({ cfAccessTeam: 'team.cloudflareaccess.com', cfAccessAud: 'a' }).status
    ).toBe('warn')
    expect(
      checkCfAccessConfig({
        cfAccessTeam: 'team.cloudflareaccess.com',
        cfAccessAud: 'a',
        trustProxy: true,
        socketPath: '/tmp/op.sock',
      }).status
    ).toBe('warn')
    expect(
      checkCfAccessConfig({
        cfAccessTeam: 'team.cloudflareaccess.com',
        cfAccessAud: 'a',
        trustProxy: true,
      }).status
    ).toBe('ok')
  })

  it('auto-detects installed service --data-dir in status/paths/doctor and honors explicit overrides', async () => {
    if (process.platform === 'win32') return
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-autodd-')))
    tempDirs.push(root)
    const homeDir = path.join(root, 'home')
    const svcDataDir = path.join(root, 'svc-data')
    const overrideDir = path.join(root, 'override-data')
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(svcDataDir, { recursive: true, mode: 0o700 })
    const platform = process.platform === 'darwin' ? 'darwin' : 'linux'
    installServiceFiles({
      platform,
      homeDir,
      dryRun: false,
      spec: {
        repoRoot: root,
        dataDir: svcDataDir,
        nodePath: process.execPath,
        pathEnv: '/usr/bin:/bin',
      },
    })

    const out: string[] = []
    await runStatusCommand(['--json'], {
      env: { HOME: homeDir, PATH: '' },
      platform,
      homeDir,
      stdout: (line) => out.push(line),
    })
    expect((JSON.parse(out[0] ?? '{}') as { dataDir?: string }).dataDir).toBe(svcDataDir)

    const detectedPaths = buildOpenPiPaths(root, {
      repoRoot: root,
      env: { HOME: homeDir, PATH: '' },
      platform,
      homeDir,
    })
    expect(detectedPaths.dataDir).toBe(svcDataDir)

    const explicitPaths = buildOpenPiPaths(
      root,
      { repoRoot: root, env: { HOME: homeDir, PATH: '' }, platform, homeDir },
      overrideDir
    )
    expect(explicitPaths.dataDir).toBe(overrideDir)

    const doctorOut: string[] = []
    await runDoctorCommand(['--json'], {
      repoRoot: root,
      env: { HOME: homeDir, PATH: '' },
      platform,
      homeDir,
      stdout: (line) => doctorOut.push(line),
    })
    const report = JSON.parse(doctorOut[0] ?? '{}') as {
      checks: Array<{ name: string; status: string }>
    }
    expect(report.checks.some((c) => c.name === 'cloudflared')).toBe(true)
    expect(report.checks.some((c) => c.name === 'allowed_origins')).toBe(true)
    expect(report.checks.some((c) => c.name === 'cf_access')).toBe(true)
  })
})
