import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSandboxedExecutionEnv } from '../server/pi/durable/sandboxedEnv'
import {
  asciiCaseInsensitiveRegex,
  buildMacosSeatbeltProfile,
  ensureSandboxTmpDir,
  escapeSeatbeltString,
  probeMacosSandbox,
  resetMacosSandboxProbeForTests,
  resolveWorkspaceGitDirs,
} from '../server/services/macosSandbox'
import {
  clearHardProtectedRoots,
  registerHardProtectedRoots,
} from '../server/services/protectedPathsNorm'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  clearHardProtectedRoots()
  resetMacosSandboxProbeForTests()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('macosSandbox profile & git-dir helpers', () => {
  it('escapes quotes, backslashes, and trailing slashes in Seatbelt strings', () => {
    expect(escapeSeatbeltString('/tmp/a "b"\\c///')).toBe('/tmp/a \\"b\\"\\\\c')
    expect(escapeSeatbeltString('/')).toBe('/')
  })

  it('expands ASCII literals into APFS case-insensitive character classes', () => {
    expect(asciiCaseInsensitiveRegex('.env')).toBe('\\.[eE][nN][vV]')
    expect(asciiCaseInsensitiveRegex('.git')).toBe('\\.[gG][iI][tT]')
  })

  it('builds a Seatbelt profile with file-link/file-clone denies and hard roots last', () => {
    const base = makeTempDir('openpi-sb-unit-')
    const ws = path.join(base, 'my ws')
    const sbTmp = path.join(base, 'sb-tmp')
    const userData = path.join(base, 'userData')
    for (const d of [ws, sbTmp, userData]) fs.mkdirSync(d, { recursive: true })
    registerHardProtectedRoots([userData])

    const profile = buildMacosSeatbeltProfile({
      workspacePath: ws,
      sandboxTmpDir: sbTmp,
      homeDir: path.join(base, 'home'),
    })

    expect(profile).toContain('(version 1)')
    expect(profile).toContain('(deny file-write* file-link file-clone (subpath "/"))')
    expect(profile).toContain('(subpath "' + escapeSeatbeltString(ws) + '")')
    expect(profile).toContain('file-link file-clone')
    expect(profile).toContain('\\.[eE][nN][vV]')
    expect(profile).toContain('\\.[gG][iI][tT]')
    expect(profile.trimEnd().endsWith(`(subpath "${escapeSeatbeltString(userData)}"))`)).toBe(true)
  })

  it('rejects empty or root workspace paths', () => {
    const tmp = makeTempDir('openpi-sb-root-')
    expect(() => buildMacosSeatbeltProfile({ workspacePath: '/', sandboxTmpDir: tmp })).toThrow(
      /root workspace/i
    )
    expect(() => buildMacosSeatbeltProfile({ workspacePath: '   ', sandboxTmpDir: tmp })).toThrow(
      /root workspace/i
    )
  })

  it('resolves standard .git dirs and worktree gitdir + commondir', () => {
    const base = makeTempDir('openpi-sb-git-')
    const repo = path.join(base, 'repo')
    const sub = path.join(repo, 'nested', 'dir')
    const wt = path.join(base, 'wt')
    const fakeGitDir = path.join(repo, '.git', 'worktrees', 'wt')
    fs.mkdirSync(sub, { recursive: true })
    fs.mkdirSync(fakeGitDir, { recursive: true })
    fs.mkdirSync(wt, { recursive: true })
    fs.mkdirSync(path.join(repo, '.git', 'objects'), { recursive: true })
    fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${fakeGitDir}\n`)
    fs.writeFileSync(path.join(fakeGitDir, 'HEAD'), 'ref: refs/heads/wt\n')
    fs.writeFileSync(path.join(fakeGitDir, 'commondir'), '../..\n')

    expect(resolveWorkspaceGitDirs(sub)).toEqual([path.join(repo, '.git')])
    const wtDirs = resolveWorkspaceGitDirs(wt)
    expect(wtDirs).toContain(fakeGitDir)
    expect(wtDirs).toContain(path.join(repo, '.git'))
  })

  it('rejects symlinked sandbox temp directory replacement', () => {
    const base = makeTempDir('openpi-sb-symlink-')
    const ws = path.join(base, 'ws')
    const tmpBase = path.join(base, 'tmp')
    const target = path.join(base, 'outside-target')
    fs.mkdirSync(ws, { recursive: true })
    fs.mkdirSync(tmpBase, { recursive: true })
    fs.mkdirSync(target, { recursive: true })

    const sbDir = ensureSandboxTmpDir(ws, tmpBase)
    fs.rmSync(sbDir, { recursive: true, force: true })
    fs.symlinkSync(target, sbDir)

    expect(() => ensureSandboxTmpDir(ws, tmpBase)).toThrow(/not a symlink/i)
  })

  it('does not deny /dev/null when ~/.bash_history symlinks to /dev/null', () => {
    const base = makeTempDir('openpi-sb-devnull-')
    const ws = path.join(base, 'ws')
    const sbTmp = path.join(base, 'sb-tmp')
    const home = path.join(base, 'home')
    for (const d of [ws, sbTmp, home]) fs.mkdirSync(d, { recursive: true })
    fs.symlinkSync('/dev/null', path.join(home, '.bash_history'))
    const profile = buildMacosSeatbeltProfile({
      workspacePath: ws,
      sandboxTmpDir: sbTmp,
      homeDir: home,
    })
    const denyLines = profile.split('\n').filter((line) => line.startsWith('(deny '))
    expect(denyLines.some((line) => line.includes('"/dev/null"'))).toBe(false)
  })

  it('returns honest inactive status on non-darwin platforms', () => {
    const status = probeMacosSandbox({ platform: 'linux' })
    expect(status.active).toBe(false)
    expect(status.backend).toBe('none')
    expect(status.scope).toBe('none')
  })
})

describe('createSandboxedExecutionEnv wrapper contract', () => {
  function makeStubEnv(cwd: string): {
    env: ExecutionEnv
    execSpy: ReturnType<typeof vi.fn>
  } {
    const inner = new NodeExecutionEnv({ cwd })
    const execSpy = vi.fn(async () => ({ ok: true as const, value: { exitCode: 0 } }))
    const wrappedInner: ExecutionEnv = Object.assign(
      Object.create(Object.getPrototypeOf(inner)),
      inner,
      {
        exec: execSpy,
      }
    )
    return { env: wrappedInner, execSpy }
  }

  it('passes through unchanged on unsupported platforms (win32)', async () => {
    const ws = makeTempDir('openpi-sb-win32-')
    const { env: inner, execSpy } = makeStubEnv(ws)
    const sb = createSandboxedExecutionEnv(inner, { workspacePath: ws, platform: 'win32' })
    const res = await sb.exec('echo hi', undefined, BACKGROUND_CONTEXT)
    expect(res.ok).toBe(true)
    expect(execSpy).toHaveBeenCalledWith('echo hi', undefined, BACKGROUND_CONTEXT)
  })

  it('fails closed on darwin when probe is unhealthy without calling inner.exec', async () => {
    const ws = makeTempDir('openpi-sb-fail-')
    const { env: inner, execSpy } = makeStubEnv(ws)
    const sb = createSandboxedExecutionEnv(inner, {
      workspacePath: ws,
      platform: 'darwin',
      probe: () => ({ active: false, backend: 'none', scope: 'none', reason: 'probe broken' }),
    })
    const res = await sb.exec('echo hi', undefined, BACKGROUND_CONTEXT)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error.code).toBe('spawn_error')
      expect(res.error.message).toContain('probe broken')
    }
    expect(execSpy).not.toHaveBeenCalled()
  })

  it('fails closed on darwin for root workspace without calling inner.exec', async () => {
    const { env: inner, execSpy } = makeStubEnv('/')
    const sb = createSandboxedExecutionEnv(inner, {
      workspacePath: '/',
      platform: 'darwin',
      probe: () => ({ active: true, backend: 'macos-seatbelt', scope: 'filesystem' }),
    })
    const res = await sb.exec('echo hi', undefined, BACKGROUND_CONTEXT)
    expect(res.ok).toBe(false)
    expect(execSpy).not.toHaveBeenCalled()
  })
})

describe.skipIf(process.platform !== 'darwin')('macOS kernel sandbox-exec enforcement', () => {
  it('enforces workspace writes, denies outside/secrets/APFS-CI/hardlink/clone, and preserves worktree git status', async () => {
    const base = makeTempDir('openpi-sb-kernel-')
    const repo = path.join(base, 'repo')
    const wt = path.join(base, 'wt')
    const outside = path.join(base, 'outside')
    const fakeHome = path.join(base, 'home')
    const userData = path.join(base, 'userData')
    const sbTmpBase = path.join(base, 'sb-root')
    for (const d of [repo, outside, path.join(fakeHome, '.ssh'), userData, sbTmpBase]) {
      fs.mkdirSync(d, { recursive: true })
    }
    fs.writeFileSync(path.join(fakeHome, '.ssh', 'id_rsa'), 'PRIVATE-KEY-FIXTURE')
    fs.writeFileSync(path.join(fakeHome, '.npmrc'), 'registry=https://registry.npmjs.org/\n')
    fs.writeFileSync(path.join(userData, 'openpi.sqlite'), 'DB-FIXTURE')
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

    fs.writeFileSync(path.join(wt, '.env'), 'TOKEN=fixture')
    fs.writeFileSync(path.join(wt, '.env.example'), 'TOKEN=example')

    const status = probeMacosSandbox({ force: true })
    expect(status).toEqual({ active: true, backend: 'macos-seatbelt', scope: 'filesystem' })

    const inner = new NodeExecutionEnv({ cwd: wt })
    const sb = createSandboxedExecutionEnv(inner, {
      workspacePath: wt,
      homeDir: fakeHome,
      baseTmpDir: sbTmpBase,
    })

    const run = async (cmd: string) => {
      let output = ''
      const res = await sb.exec(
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

    // 1. Workspace write succeeds
    expect((await run('echo ok > ws-file.txt && cat ws-file.txt')).exitCode).toBe(0)
    expect(fs.readFileSync(path.join(wt, 'ws-file.txt'), 'utf8').trim()).toBe('ok')

    // 2. Outside-workspace write (even sibling under os.tmpdir()) and hardlink escape fail EPERM
    const outWrite = await run(`echo nope > "${outside}/escaped.txt"`)
    expect(outWrite.exitCode).not.toBe(0)
    expect(fs.existsSync(path.join(outside, 'escaped.txt'))).toBe(false)
    fs.writeFileSync(path.join(outside, 'unprotected.txt'), 'original')
    expect((await run(`ln "${outside}/unprotected.txt" linked-out.txt`)).exitCode).not.toBe(0)
    expect(fs.existsSync(path.join(wt, 'linked-out.txt'))).toBe(false)

    // 3. .env and uppercase .ENV (APFS case-insensitive) read/write/hardlink/clone fail EPERM
    expect((await run('cat .env')).exitCode).not.toBe(0)
    expect((await run('cat .ENV')).exitCode).not.toBe(0)
    expect((await run('ln .env leak1.txt')).exitCode).not.toBe(0)
    expect((await run('cp -c .env leak2.txt')).exitCode).not.toBe(0)
    expect(fs.existsSync(path.join(wt, 'leak1.txt'))).toBe(false)
    expect(fs.existsSync(path.join(wt, 'leak2.txt'))).toBe(false)

    // 4. .env.example readable and writable inside workspace, denied outside
    expect((await run('cat .env.example')).exitCode).toBe(0)
    expect((await run('echo updated > .env.example')).exitCode).toBe(0)
    expect((await run(`echo nope > "${outside}/.env.example"`)).exitCode).not.toBe(0)

    // 5. Fake ~/.ssh and OpenPi userData hard root denied
    expect((await run(`cat "${fakeHome}/.ssh/id_rsa"`)).exitCode).not.toBe(0)
    expect((await run(`cat "${userData}/openpi.sqlite"`)).exitCode).not.toBe(0)

    // 6. Nested sandbox-exec escape fails
    const nestedCmd = `/usr/bin/sandbox-exec -p '(version 1)(allow default)' /bin/bash -c 'cat "${userData}/openpi.sqlite"'`
    expect((await run(nestedCmd)).exitCode).not.toBe(0)

    // 7. Worktree git status succeeds on stat-dirty file; git add / .git write denied
    expect((await run('git status --short')).exitCode).toBe(0)
    expect((await run('git add ws-file.txt')).exitCode).not.toBe(0)

    await sb.cleanup(BACKGROUND_CONTEXT)
  })
})
