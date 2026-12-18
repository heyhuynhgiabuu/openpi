import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SandboxStatus } from '../../src/lib/permissionTypes'
import { escapeSeatbeltString, MACOS_SANDBOX_EXEC_PATH } from './macosSandbox'
import { buildMacosNetworkSandboxRules } from './macosSandboxNetwork'

export interface ProbeMacosSandboxOptions {
  platform?: NodeJS.Platform
  sandboxExecPath?: string
  networkEgress?: boolean
  force?: boolean
}

let cachedFsStatus: SandboxStatus | null = null
let cachedNetStatus: SandboxStatus | null = null

export function resetMacosSandboxProbeForTests(): void {
  cachedFsStatus = null
  cachedNetStatus = null
}

function failStatus(reason: string): SandboxStatus {
  return { active: false, backend: 'none', scope: 'none', reason }
}

export function probeMacosSandbox(options: ProbeMacosSandboxOptions = {}): SandboxStatus {
  const wantNetwork = options.networkEgress === true
  const isDefaultCall =
    options.platform === undefined && options.sandboxExecPath === undefined && !options.force
  if (isDefaultCall) {
    const cached = wantNetwork ? cachedNetStatus : cachedFsStatus
    if (cached) return cached
  }

  const finish = (status: SandboxStatus): SandboxStatus => {
    if (isDefaultCall) {
      if (wantNetwork) cachedNetStatus = status
      else cachedFsStatus = status
    }
    return status
  }

  const platform = options.platform ?? process.platform
  if (platform !== 'darwin') {
    return finish(failStatus('Filesystem sandbox is currently implemented for macOS only.'))
  }

  const sandboxBin = options.sandboxExecPath ?? MACOS_SANDBOX_EXEC_PATH
  if (!fs.existsSync(sandboxBin)) {
    return finish(failStatus(`macOS sandbox binary not found at ${sandboxBin}.`))
  }

  let probeBase: string | null = null
  try {
    probeBase = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-sb-probe-')))
    const allowedDir = path.join(probeBase, 'allowed')
    const deniedDir = path.join(probeBase, 'denied')
    fs.mkdirSync(allowedDir, { recursive: true })
    fs.mkdirSync(deniedDir, { recursive: true })
    const okFile = path.join(allowedDir, 'ok.txt')
    const failFile = path.join(deniedDir, 'fail.txt')
    const profile = [
      '(version 1)',
      '(allow default)',
      '(deny file-write* (subpath "/"))',
      `(allow file-write* (subpath "${escapeSeatbeltString(allowedDir)}") (literal "/dev/null"))`,
    ].join('\n')

    const allowRun = spawnSync(
      sandboxBin,
      ['-p', profile, '--', '/bin/bash', '-c', 'printf ok > "$1"', '_', okFile],
      { cwd: allowedDir, encoding: 'utf8', timeout: 5000 }
    )
    if (allowRun.error || allowRun.status !== 0 || !fs.existsSync(okFile)) {
      const detail = allowRun.error?.message || allowRun.stderr?.trim() || `exit ${allowRun.status}`
      return finish(failStatus(`macOS sandbox probe failed to allow workspace write (${detail}).`))
    }

    const denyRun = spawnSync(
      sandboxBin,
      ['-p', profile, '--', '/bin/bash', '-c', 'printf nope > "$1"', '_', failFile],
      { cwd: allowedDir, encoding: 'utf8', timeout: 5000 }
    )
    if (denyRun.status === 0 || fs.existsSync(failFile)) {
      return finish(failStatus('macOS sandbox probe failed to deny outside-workspace write.'))
    }

    if (wantNetwork) {
      const netProfile = [
        '(version 1)',
        '(allow default)',
        ...buildMacosNetworkSandboxRules(65535, probeBase),
      ].join('\n')
      const netRun = spawnSync(sandboxBin, ['-p', netProfile, '--', '/bin/bash', '-c', 'true'], {
        cwd: allowedDir,
        encoding: 'utf8',
        timeout: 5000,
      })
      if (netRun.error || netRun.status !== 0) {
        const detail = netRun.error?.message || netRun.stderr?.trim() || `exit ${netRun.status}`
        return finish(failStatus(`macOS network sandbox probe failed (${detail}).`))
      }
      // Verify the kernel actually denies outbound TCP to non-proxy loopback ports (EPERM, not ECONNREFUSED).
      const netDenyRun = spawnSync(
        sandboxBin,
        ['-p', netProfile, '--', '/bin/bash', '-c', 'exec 3<>/dev/tcp/127.0.0.1/1'],
        { cwd: allowedDir, encoding: 'utf8', timeout: 5000 }
      )
      const denyStderr = netDenyRun.stderr ?? ''
      if (netDenyRun.status === 0 || !/operation not permitted/i.test(denyStderr)) {
        return finish(
          failStatus('macOS network sandbox probe failed to deny direct outbound TCP connection.')
        )
      }
      return finish({ active: true, backend: 'macos-seatbelt', scope: 'filesystem-network' })
    }

    return finish({ active: true, backend: 'macos-seatbelt', scope: 'filesystem' })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return finish(failStatus(`macOS sandbox probe error: ${msg}`))
  } finally {
    if (probeBase) {
      try {
        fs.rmSync(probeBase, { recursive: true, force: true })
      } catch {
        // ignore cleanup failures on temp probe dir
      }
    }
  }
}

export function warmMacosSandbox(onWarn?: (message: string) => void): SandboxStatus {
  const status = probeMacosSandbox()
  if (process.platform === 'darwin' && !status.active) {
    onWarn?.(`[sandbox] ${status.reason ?? 'macOS filesystem sandbox unavailable (fail-closed)'}`)
  }
  return status
}
