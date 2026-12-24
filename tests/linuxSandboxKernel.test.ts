import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT, withCancel } from '@earendil-works/chord/context'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { afterEach, describe, expect, it } from 'vitest'
import { createSandboxedExecutionEnv } from '../server/pi/durable/sandboxedEnv'
import {
  probeLinuxSandbox,
  resetLinuxSandboxProbeForTests,
  resolveLinuxBwrapPath,
} from '../server/services/linuxSandbox'
import {
  clearHardProtectedRoots,
  registerHardProtectedRoots,
} from '../server/services/protectedPathsNorm'

const tempDirs: string[] = []

function makeTempDir(prefix: string, root: string = os.tmpdir()): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(root, prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  clearHardProtectedRoots()
  resetLinuxSandboxProbeForTests()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

// Never silently skip on Linux CI (`CI=true`): forces Ubuntu 24.04 AppArmor/kernel verification!
const shouldSkipLinuxKernel =
  process.platform !== 'linux' || (!process.env.CI && !resolveLinuxBwrapPath())

describe.skipIf(shouldSkipLinuxKernel)('Linux kernel bwrap enforcement', () => {
  it('enforces workspace writes, denies outside/secrets/.git/readOnlyWorkspace, preserves worktree git status, and kills grandchildren on cancel', async () => {
    // Place outside/fakeHome/userData outside /tmp so --ro-bind / / exposes them genuinely
    // (not hidden vacuously by --tmpfs /tmp), while keeping sbTmpBase under /tmp.
    const base = makeTempDir('.openpi-bwrap-kernel-', os.homedir())
    const repo = path.join(base, 'repo')
    const wt = path.join(base, 'wt')
    const outside = path.join(base, 'outside')
    const fakeHome = path.join(base, 'home')
    const userData = path.join(base, 'userData')
    const sbTmpBase = makeTempDir('openpi-bwrap-sbroot-')
    for (const d of [repo, outside, path.join(fakeHome, '.ssh'), userData]) {
      fs.mkdirSync(d, { recursive: true })
    }
    fs.writeFileSync(path.join(outside, 'public.txt'), 'OUTSIDE-READABLE')
    fs.writeFileSync(path.join(fakeHome, 'public.txt'), 'HOME-READABLE')
    fs.writeFileSync(path.join(fakeHome, '.ssh', 'id_rsa'), 'PRIVATE-KEY-FIXTURE')
    fs.writeFileSync(path.join(fakeHome, '.npmrc'), 'NPM-SECRET-TOKEN')
    fs.symlinkSync('/dev/null', path.join(fakeHome, '.bash_history'))
    fs.writeFileSync(path.join(userData, 'openpi.sqlite'), 'DB-SECRET-FIXTURE')
    registerHardProtectedRoots([userData])

    spawnSync('git', ['init', '-b', 'main'], { cwd: repo })
    spawnSync('git', ['config', 'user.email', 'test@openpi.local'], { cwd: repo })
    spawnSync('git', ['config', 'user.name', 'OpenPi Test'], { cwd: repo })
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'v1\n')
    spawnSync('git', ['add', 'tracked.txt'], { cwd: repo })
    spawnSync('git', ['commit', '-m', 'init'], { cwd: repo })
    spawnSync('git', ['worktree', 'add', '-b', 'wt-test', wt], { cwd: repo })
    const future = new Date(Date.now() + 5000)
    fs.utimesSync(path.join(wt, 'tracked.txt'), future, future)

    fs.writeFileSync(path.join(wt, '.env'), 'ENV-SECRET-FIXTURE')
    fs.writeFileSync(path.join(wt, '.env.example'), 'TOKEN=example\n')
    fs.writeFileSync(path.join(wt, 'id_rsa'), 'WS-KEY-FIXTURE')

    const status = probeLinuxSandbox({ force: true })
    expect(status).toEqual({ active: true, backend: 'linux-bwrap', scope: 'filesystem' })

    const inner = new NodeExecutionEnv({ cwd: wt })
    const sb = createSandboxedExecutionEnv(inner, {
      workspacePath: wt,
      homeDir: fakeHome,
      baseTmpDir: sbTmpBase,
    })

    const run = async (env: typeof sb, cmd: string) => {
      let output = ''
      const res = await env.exec(
        cmd,
        {
          cwd: wt,
          env: { HOME: fakeHome, PATH: process.env.PATH ?? '/usr/bin:/bin' },
          inheritEnv: false,
          onOutput: (chunk) => {
            output += chunk
          },
        },
        BACKGROUND_CONTEXT
      )
      expect(res.ok).toBe(true)
      return { exitCode: res.ok ? res.value.exitCode : -1, output }
    }

    // 1. Workspace write + /dev/null write succeed (despite ~/.bash_history -> /dev/null)
    expect((await run(sb, 'echo ok > ws-file.txt && echo devnull > /dev/null')).exitCode).toBe(0)
    expect(fs.readFileSync(path.join(wt, 'ws-file.txt'), 'utf8').trim()).toBe('ok')

    // 2. Positive control: outside & fakeHome exist via --ro-bind / /, while outside write fails
    const outRead = await run(sb, `cat "${outside}/public.txt"`)
    expect(outRead.exitCode).toBe(0)
    expect(outRead.output).toContain('OUTSIDE-READABLE')
    const homeRead = await run(sb, `cat "${fakeHome}/public.txt"`)
    expect(homeRead.exitCode).toBe(0)
    expect(homeRead.output).toContain('HOME-READABLE')
    const outWrite = await run(sb, `echo nope > "${outside}/escaped.txt"`)
    expect(outWrite.exitCode).not.toBe(0)
    expect(fs.existsSync(path.join(outside, 'escaped.txt'))).toBe(false)

    // 3. Secrets masked: .env, ws id_rsa, ~/.ssh/id_rsa, ~/.npmrc, userData/openpi.sqlite
    const envRead = await run(sb, 'cat .env')
    expect(envRead.output).not.toContain('ENV-SECRET-FIXTURE')
    await run(sb, 'echo x > .env')
    expect(fs.readFileSync(path.join(wt, '.env'), 'utf8')).toBe('ENV-SECRET-FIXTURE')
    expect((await run(sb, 'rm -f .env')).exitCode).not.toBe(0)
    expect(fs.readFileSync(path.join(wt, '.env'), 'utf8')).toBe('ENV-SECRET-FIXTURE')

    const wsKeyRead = await run(sb, 'cat id_rsa')
    expect(wsKeyRead.output).not.toContain('WS-KEY-FIXTURE')

    const sshRead = await run(sb, `cat "${fakeHome}/.ssh/id_rsa"`)
    expect(sshRead.exitCode).not.toBe(0)
    expect(sshRead.output).not.toContain('PRIVATE-KEY-FIXTURE')

    const npmrcRead = await run(sb, `cat "${fakeHome}/.npmrc"`)
    expect(npmrcRead.output).not.toContain('NPM-SECRET-TOKEN')

    const dbRead = await run(sb, `cat "${userData}/openpi.sqlite"`)
    expect(dbRead.exitCode).not.toBe(0)
    expect(dbRead.output).not.toContain('DB-SECRET-FIXTURE')

    // 3b. Per-conversation read-only attachment dir inside hardProtectedRoots (`userData`)
    const attDir = path.join(userData, 'attachments', 'conv-1')
    const otherAttDir = path.join(userData, 'attachments', 'conv-2')
    fs.mkdirSync(attDir, { recursive: true })
    fs.mkdirSync(otherAttDir, { recursive: true })
    fs.writeFileSync(path.join(attDir, 'ok.txt'), 'ATT-CONV1-OK')
    fs.writeFileSync(path.join(otherAttDir, 'secret.txt'), 'ATT-CONV2-SECRET')
    const sbAtt = createSandboxedExecutionEnv(inner, {
      workspacePath: wt,
      homeDir: fakeHome,
      baseTmpDir: sbTmpBase,
      extraReadOnlyDirs: [attDir],
    })
    const attRead = await run(sbAtt, `cat "${attDir}/ok.txt"`)
    expect(attRead.exitCode).toBe(0)
    expect(attRead.output).toContain('ATT-CONV1-OK')
    expect((await run(sbAtt, `echo nope > "${attDir}/ok.txt"`)).exitCode).not.toBe(0)
    expect((await run(sbAtt, `cat "${otherAttDir}/secret.txt"`)).exitCode).not.toBe(0)
    expect((await run(sbAtt, `cat "${userData}/openpi.sqlite"`)).exitCode).not.toBe(0)

    // 4. Safe .env.example remains readable & writable inside workspace
    const safeEnv = await run(sb, 'cat .env.example && echo updated > .env.example')
    expect(safeEnv.exitCode).toBe(0)
    expect(safeEnv.output).toContain('TOKEN=example')

    // 5. Worktree git status succeeds; git add & .git pointer overwrite fail
    expect((await run(sb, 'git status --short')).exitCode).toBe(0)
    expect((await run(sb, 'git add ws-file.txt')).exitCode).not.toBe(0)
    expect((await run(sb, 'echo hacked > .git')).exitCode).not.toBe(0)

    // 6. Read-only workspace (Orchestrator plan phase) denies ws writes while TMPDIR stays writable
    const sbRo = createSandboxedExecutionEnv(inner, {
      workspacePath: wt,
      homeDir: fakeHome,
      baseTmpDir: sbTmpBase,
      readOnlyWorkspace: true,
    })
    expect((await run(sbRo, 'echo nope > ro-fail.txt')).exitCode).not.toBe(0)
    expect(fs.existsSync(path.join(wt, 'ro-fail.txt'))).toBe(false)
    expect((await run(sbRo, 'echo ok > "$TMPDIR/plan-tmp.txt"')).exitCode).toBe(0)

    // 7. Cancelling context kills bwrap and backgrounded grandchild cleanly (no hang)
    const { context: cancelCtx, cancel } = withCancel(BACKGROUND_CONTEXT)
    const t0 = Date.now()
    const cancelTimer = setTimeout(() => cancel(), 250)
    try {
      await sb.exec(
        'sleep 30 & wait',
        { cwd: wt, env: { HOME: fakeHome, PATH: process.env.PATH ?? '/usr/bin:/bin' } },
        cancelCtx
      )
    } catch {
      // Cancelled exec may reject with AbortError or return a non-zero exit code.
    } finally {
      clearTimeout(cancelTimer)
    }
    expect(Date.now() - t0).toBeLessThan(4000)

    await sb.cleanup(BACKGROUND_CONTEXT)
  }, 20_000)
})
