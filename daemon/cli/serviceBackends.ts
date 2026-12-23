import { spawnSync } from 'node:child_process'
import { LAUNCHD_LABEL, SYSTEMD_UNIT, type ServicePlatform } from './serviceFiles'

export interface ServiceCommandResult {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
}

export type ServiceRunner = (cmd: string, args: readonly string[]) => ServiceCommandResult

export interface BackendCtx {
  readonly platform: ServicePlatform
  readonly filePath: string
  readonly uid: number | undefined
  readonly runner: ServiceRunner
  readonly sleepMs?: (ms: number) => void
  readonly writeOut: (line: string) => void
  readonly writeErr: (line: string) => void
}

const LAUNCHD_UNLOAD_POLL_MS = 100
const LAUNCHD_UNLOAD_MAX_POLLS = 25
const LAUNCHD_BOOTSTRAP_RETRY_MS = 200
const MAX_SYNC_SLEEP_MS = 5_000

const SYNC_SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4))

function defaultSleepMs(ms: number): void {
  if (!Number.isFinite(ms) || ms <= 0) return
  Atomics.wait(SYNC_SLEEP_ARRAY, 0, 0, Math.min(Math.ceil(ms), MAX_SYNC_SLEEP_MS))
}

export function defaultServiceRunner(cmd: string, args: readonly string[]): ServiceCommandResult {
  const res = spawnSync(cmd, [...args], { encoding: 'utf8' })
  return {
    ok: !res.error && res.status === 0,
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? '').trim(),
  }
}

export function isSystemdServiceStopped(ctx: BackendCtx): { stopped: boolean; stderr: string } {
  const st = ctx.runner('systemctl', ['--user', 'is-active', SYSTEMD_UNIT])
  const state = st.stdout.trim()
  return {
    stopped: !st.ok && (state === 'inactive' || state === 'failed' || state === 'unknown'),
    stderr: st.stderr,
  }
}

export function isServiceRunning(ctx: BackendCtx): boolean {
  if (ctx.platform === 'linux') {
    return ctx.runner('systemctl', ['--user', 'is-active', SYSTEMD_UNIT]).ok
  }
  const res = ctx.runner('launchctl', ['list', LAUNCHD_LABEL])
  if (!res.ok) return false
  // Loaded-but-stopped launchd jobs exit 0 with no PID field; require a positive numeric PID line.
  return /^\s*"PID"\s*=\s*[1-9]\d*;?\s*$/m.test(res.stdout)
}

export function queryServiceState(ctx: BackendCtx): string {
  if (ctx.platform === 'darwin') {
    return ctx.runner('launchctl', ['list', LAUNCHD_LABEL]).ok ? 'loaded' : 'not_loaded'
  }
  const check = ctx.runner('systemctl', ['--user', 'is-active', SYSTEMD_UNIT])
  return check.stdout || (check.ok ? 'active' : 'inactive')
}

export function loadInstalledService(ctx: BackendCtx): number {
  if (ctx.platform === 'darwin') {
    const sleep = ctx.sleepMs ?? defaultSleepMs
    const isLoaded = () => ctx.runner('launchctl', ['list', LAUNCHD_LABEL]).ok
    const target = ctx.uid !== undefined ? `gui/${ctx.uid}` : null
    let bootErr = ''
    if (target) {
      if (isLoaded()) {
        const out = ctx.runner('launchctl', ['bootout', `${target}/${LAUNCHD_LABEL}`])
        let unloaded = !isLoaded()
        for (let attempt = 0; !unloaded && attempt < LAUNCHD_UNLOAD_MAX_POLLS; attempt += 1) {
          sleep(LAUNCHD_UNLOAD_POLL_MS)
          unloaded = !isLoaded()
        }
        if (!unloaded) {
          if (out.stderr) ctx.writeErr(out.stderr)
          ctx.writeErr(
            `Failed to unload existing LaunchAgent (${LAUNCHD_LABEL}) before reload; try again after launchctl bootout ${target}/${LAUNCHD_LABEL}.`
          )
          return 1
        }
      }
      let boot = ctx.runner('launchctl', ['bootstrap', target, ctx.filePath])
      if (!boot.ok) {
        sleep(LAUNCHD_BOOTSTRAP_RETRY_MS)
        boot = ctx.runner('launchctl', ['bootstrap', target, ctx.filePath])
      }
      if (boot.ok && isLoaded()) {
        ctx.writeOut('Started Coca background service (launchd).')
        return 0
      }
      bootErr = boot.stderr || `LaunchAgent (${LAUNCHD_LABEL}) did not register after bootstrap.`
    }
    const loaded = ctx.runner('launchctl', ['load', '-w', ctx.filePath])
    if (loaded.ok && isLoaded()) {
      ctx.writeOut('Started Coca background service (launchd).')
      return 0
    }
    if (loaded.stderr && loaded.stderr !== bootErr) ctx.writeErr(loaded.stderr)
    if (bootErr) ctx.writeErr(bootErr)
    if (loaded.ok) {
      ctx.writeErr(`LaunchAgent (${LAUNCHD_LABEL}) is still not loaded after launchctl load -w.`)
    }
    ctx.writeErr(
      `Could not load LaunchAgent. Run: launchctl bootstrap gui/${ctx.uid ?? '$(id -u)'} ${JSON.stringify(ctx.filePath)}`
    )
    return 1
  }
  const reloaded = ctx.runner('systemctl', ['--user', 'daemon-reload'])
  const enabled = reloaded.ok
    ? ctx.runner('systemctl', ['--user', 'enable', SYSTEMD_UNIT])
    : reloaded
  const restarted = enabled.ok
    ? ctx.runner('systemctl', ['--user', 'restart', SYSTEMD_UNIT])
    : enabled
  if (restarted.ok) {
    ctx.writeOut('Started Coca background service (systemd --user).')
    return 0
  }
  if (restarted.stderr) ctx.writeErr(restarted.stderr)
  ctx.writeErr(
    `Could not enable/restart systemd service. Run: systemctl --user daemon-reload && systemctl --user enable --now ${SYSTEMD_UNIT}`
  )
  return 1
}

export function startServiceBackend(ctx: BackendCtx): number {
  if (ctx.platform === 'darwin') {
    const target = ctx.uid !== undefined ? `gui/${ctx.uid}` : null
    if (target) {
      const action = ctx.runner('launchctl', ['list', LAUNCHD_LABEL]).ok
        ? ['kickstart', `${target}/${LAUNCHD_LABEL}`]
        : ['bootstrap', target, ctx.filePath]
      const res = ctx.runner('launchctl', action)
      if (res.ok) {
        ctx.writeOut('Coca background service is running (launchd).')
        return 0
      }
      if (res.stderr) ctx.writeErr(res.stderr)
    }
    const loaded = ctx.runner('launchctl', ['load', '-w', ctx.filePath])
    if (loaded.ok) {
      ctx.writeOut('Started Coca background service (launchd).')
      return 0
    }
    if (loaded.stderr) ctx.writeErr(loaded.stderr)
    return 1
  }
  const reloaded = ctx.runner('systemctl', ['--user', 'daemon-reload'])
  const started = reloaded.ok
    ? ctx.runner('systemctl', ['--user', 'start', SYSTEMD_UNIT])
    : reloaded
  if (started.ok) {
    ctx.writeOut('Started Coca background service (systemd --user).')
    return 0
  }
  if (started.stderr) ctx.writeErr(started.stderr)
  return 1
}

export function stopServiceBackend(ctx: BackendCtx): number {
  if (ctx.platform === 'darwin') {
    if (!ctx.runner('launchctl', ['list', LAUNCHD_LABEL]).ok) {
      ctx.writeOut('Coca background service is already stopped.')
      return 0
    }
    if (
      ctx.uid !== undefined &&
      ctx.runner('launchctl', ['bootout', `gui/${ctx.uid}/${LAUNCHD_LABEL}`]).ok
    ) {
      ctx.writeOut(
        `Stopped Coca background service (launchd). Service file kept at ${ctx.filePath}.`
      )
      return 0
    }
    const unloaded = ctx.runner('launchctl', ['unload', ctx.filePath])
    if (unloaded.ok) {
      ctx.writeOut(
        `Stopped Coca background service (launchd). Service file kept at ${ctx.filePath}.`
      )
      return 0
    }
    if (unloaded.stderr) ctx.writeErr(unloaded.stderr)
    return 1
  }
  const stopped = ctx.runner('systemctl', ['--user', 'stop', SYSTEMD_UNIT])
  if (stopped.ok) {
    ctx.writeOut(
      `Stopped Coca background service (systemd --user). Service file kept at ${ctx.filePath}.`
    )
    return 0
  }
  if (stopped.stderr) ctx.writeErr(stopped.stderr)
  return 1
}

export function restartServiceBackend(ctx: BackendCtx, ifRunning: boolean): number {
  if (ctx.platform === 'darwin') {
    const target = ctx.uid !== undefined ? `gui/${ctx.uid}` : null
    if (target) {
      const kicked = ctx.runner('launchctl', ['kickstart', '-k', `${target}/${LAUNCHD_LABEL}`])
      if (kicked.ok) {
        ctx.writeOut('Restarted Coca background service (launchd).')
        return 0
      }
      if (!ifRunning && ctx.runner('launchctl', ['bootstrap', target, ctx.filePath]).ok) {
        ctx.writeOut('Started Coca background service (launchd).')
        return 0
      }
      if (kicked.stderr) ctx.writeErr(kicked.stderr)
    }
    if (!ifRunning && ctx.runner('launchctl', ['load', '-w', ctx.filePath]).ok) {
      ctx.writeOut('Started Coca background service (launchd).')
      return 0
    }
    return 1
  }
  const reloaded = ctx.runner('systemctl', ['--user', 'daemon-reload'])
  const action = ifRunning ? 'try-restart' : 'restart'
  const restarted = reloaded.ok
    ? ctx.runner('systemctl', ['--user', action, SYSTEMD_UNIT])
    : reloaded
  if (restarted.ok) {
    ctx.writeOut('Restarted Coca background service (systemd --user).')
    return 0
  }
  if (restarted.stderr) ctx.writeErr(restarted.stderr)
  return 1
}

export function unloadServiceBackend(ctx: BackendCtx): boolean {
  if (ctx.platform === 'darwin') {
    if (!ctx.runner('launchctl', ['list', LAUNCHD_LABEL]).ok) return true
    let bootErr = ''
    if (ctx.uid !== undefined) {
      const out = ctx.runner('launchctl', ['bootout', `gui/${ctx.uid}/${LAUNCHD_LABEL}`])
      if (out.ok) return true
      bootErr = out.stderr
    }
    const unloaded = ctx.runner('launchctl', ['unload', '-w', ctx.filePath])
    if (unloaded.ok) return true
    if (bootErr) ctx.writeErr(bootErr)
    if (unloaded.stderr && unloaded.stderr !== bootErr) ctx.writeErr(unloaded.stderr)
    ctx.writeErr(`Failed to unload LaunchAgent; keeping service file at ${ctx.filePath}.`)
    return false
  }
  const disabled = ctx.runner('systemctl', ['--user', 'disable', '--now', SYSTEMD_UNIT])
  if (disabled.ok) return true
  const before = isSystemdServiceStopped(ctx)
  if (before.stopped) {
    if (disabled.stderr) ctx.writeErr(`Warning: ${disabled.stderr}`)
    return true
  }
  const stopped = ctx.runner('systemctl', ['--user', 'stop', SYSTEMD_UNIT])
  const after = isSystemdServiceStopped(ctx)
  if (stopped.ok && after.stopped) {
    if (disabled.stderr) ctx.writeErr(`Warning: ${disabled.stderr}`)
    return true
  }
  const detail = stopped.stderr || disabled.stderr || after.stderr || before.stderr
  if (detail) ctx.writeErr(detail)
  ctx.writeErr(`Failed to stop ${SYSTEMD_UNIT}; keeping service file at ${ctx.filePath}.`)
  return false
}
