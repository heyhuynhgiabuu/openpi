import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SandboxStatus } from '../../src/lib/permissionTypes'
import { resolveLinuxBwrapPath, resolveLinuxShell } from './linuxSandbox'

export interface ProbeLinuxSandboxOptions {
  platform?: NodeJS.Platform
  bwrapPath?: string
  force?: boolean
}

let cachedLinuxStatus: SandboxStatus | null = null

export function resetLinuxSandboxProbeForTests(): void {
  cachedLinuxStatus = null
}

function failStatus(reason: string): SandboxStatus {
  return { active: false, backend: 'none', scope: 'none', reason }
}

/**
 * Verify that Linux `bubblewrap` (`bwrap`) is installed at a trusted system path and that
 * unprivileged user namespaces + filesystem confinement actually enforce allow, outside-write
 * deny, file secret masking (`/dev/null`), and directory secret masking (`--tmpfs`).
 */
export function probeLinuxSandbox(options: ProbeLinuxSandboxOptions = {}): SandboxStatus {
  const isDefaultCall =
    options.platform === undefined && options.bwrapPath === undefined && !options.force
  if (isDefaultCall && cachedLinuxStatus) return cachedLinuxStatus

  const finish = (status: SandboxStatus): SandboxStatus => {
    if (isDefaultCall) cachedLinuxStatus = status
    return status
  }

  const platform = options.platform ?? process.platform
  if (platform !== 'linux') {
    return finish(failStatus('Linux bwrap sandbox only runs on Linux.'))
  }

  const bwrapBin = resolveLinuxBwrapPath(options.bwrapPath)
  if (!bwrapBin) {
    return finish(
      failStatus('Install bubblewrap (`bwrap`) to enable the Linux filesystem sandbox.')
    )
  }

  const shell = resolveLinuxShell()
  let probeBase: string | null = null
  try {
    probeBase = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-bwrap-probe-')))
    const allowedDir = path.join(probeBase, 'allowed')
    const deniedDir = path.join(probeBase, 'denied')
    const secretDir = path.join(probeBase, 'secret-dir')
    fs.mkdirSync(allowedDir, { recursive: true })
    fs.mkdirSync(deniedDir, { recursive: true })
    fs.mkdirSync(secretDir, { recursive: true })

    const okFile = path.join(allowedDir, 'ok.txt')
    const failFile = path.join(deniedDir, 'fail.txt')
    const secretFile = path.join(allowedDir, 'secret.txt')
    const secretDirFile = path.join(secretDir, 'key.txt')
    fs.writeFileSync(secretFile, 'SECRET_PROBE_FIXTURE')
    fs.writeFileSync(secretDirFile, 'SECRET_DIR_FIXTURE')

    const baseArgs = [
      '--ro-bind',
      '/',
      '/',
      '--dev',
      '/dev',
      '--proc',
      '/proc',
      '--tmpfs',
      '/tmp',
      '--unshare-pid',
      '--unshare-ipc',
      '--unshare-uts',
      '--die-with-parent',
      '--new-session',
      '--cap-drop',
      'ALL',
      '--ro-bind',
      deniedDir,
      deniedDir,
      '--bind',
      allowedDir,
      allowedDir,
      '--ro-bind',
      '/dev/null',
      secretFile,
      '--tmpfs',
      secretDir,
      '--chdir',
      allowedDir,
      '--',
      shell,
      '-c',
    ]

    const allowRun = spawnSync(bwrapBin, [...baseArgs, 'printf ok > "$1"', '_', okFile], {
      cwd: allowedDir,
      encoding: 'utf8',
      timeout: 5000,
    })
    if (allowRun.error || allowRun.status !== 0 || !fs.existsSync(okFile)) {
      const detail = allowRun.error?.message || allowRun.stderr?.trim() || `exit ${allowRun.status}`
      return finish(
        failStatus(
          `Linux bwrap sandbox unavailable (unprivileged user namespaces may be blocked by AppArmor/kernel): ${detail}`
        )
      )
    }

    const denyWriteRun = spawnSync(bwrapBin, [...baseArgs, 'printf nope > "$1"', '_', failFile], {
      cwd: allowedDir,
      encoding: 'utf8',
      timeout: 5000,
    })
    if (denyWriteRun.status === 0 || fs.existsSync(failFile)) {
      return finish(failStatus('Linux bwrap probe failed to deny outside-workspace write.'))
    }

    const secretReadRun = spawnSync(bwrapBin, [...baseArgs, 'cat "$1"', '_', secretFile], {
      cwd: allowedDir,
      encoding: 'utf8',
      timeout: 5000,
    })
    if ((secretReadRun.stdout ?? '').includes('SECRET_PROBE_FIXTURE')) {
      return finish(failStatus('Linux bwrap probe failed to mask secret file reads.'))
    }

    // Bind-mounting `/dev/null` (a character device) may accept `O_WRONLY` into the bit-bucket
    // under Linux `may_open()` without touching the host inode; verify host file integrity and
    // that unlinking the mounted secret fails (`EBUSY`).
    spawnSync(bwrapBin, [...baseArgs, 'printf nope > "$1"', '_', secretFile], {
      cwd: allowedDir,
      encoding: 'utf8',
      timeout: 5000,
    })
    const secretRmRun = spawnSync(bwrapBin, [...baseArgs, 'rm -f "$1"', '_', secretFile], {
      cwd: allowedDir,
      encoding: 'utf8',
      timeout: 5000,
    })
    if (
      secretRmRun.status === 0 ||
      fs.readFileSync(secretFile, 'utf8') !== 'SECRET_PROBE_FIXTURE'
    ) {
      return finish(failStatus('Linux bwrap probe failed to protect masked secret file writes.'))
    }

    const secretDirReadRun = spawnSync(bwrapBin, [...baseArgs, 'cat "$1"', '_', secretDirFile], {
      cwd: allowedDir,
      encoding: 'utf8',
      timeout: 5000,
    })
    if (
      secretDirReadRun.status === 0 ||
      (secretDirReadRun.stdout ?? '').includes('SECRET_DIR_FIXTURE')
    ) {
      return finish(failStatus('Linux bwrap probe failed to mask secret directory.'))
    }

    return finish({ active: true, backend: 'linux-bwrap', scope: 'filesystem' })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return finish(failStatus(`Linux bwrap sandbox probe error: ${msg}`))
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

export function warmLinuxSandbox(onWarn?: (message: string) => void): SandboxStatus {
  const status = probeLinuxSandbox()
  if (process.platform === 'linux' && !status.active) {
    onWarn?.(`[sandbox] ${status.reason ?? 'Linux bwrap filesystem sandbox unavailable'}`)
  }
  return status
}
