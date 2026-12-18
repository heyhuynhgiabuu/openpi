import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSandboxedExecutionEnv } from '../electron/pi/durable/sandboxedEnv'
import type { EgressProxyHandle } from '../electron/services/egressProxy'
import {
  buildLinuxBwrapArgs,
  probeLinuxSandbox,
  resetLinuxSandboxProbeForTests,
} from '../electron/services/linuxSandbox'
import { scanWorkspaceLinuxSecrets } from '../electron/services/linuxSandboxScan'
import {
  probeLocalSandbox,
  resetLocalSandboxProbesForTests,
} from '../electron/services/localSandbox'
import {
  clearHardProtectedRoots,
  registerHardProtectedRoots,
} from '../electron/services/protectedPathsNorm'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function indexOfPair(args: readonly string[], flag: string, value: string): number {
  for (let i = 0; i < args.length - 1; i += 1) {
    if (args[i] === flag && args[i + 1] === value) return i
  }
  return -1
}

function indexOfTriple(args: readonly string[], flag: string, a: string, b: string): number {
  for (let i = 0; i < args.length - 2; i += 1) {
    if (args[i] === flag && args[i + 1] === a && args[i + 2] === b) return i
  }
  return -1
}

afterEach(() => {
  clearHardProtectedRoots()
  resetLinuxSandboxProbeForTests()
  resetLocalSandboxProbesForTests()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('linuxSandbox argument builder & BFS secret scanner', () => {
  it('emits 4-phase mount ordering with commondir before worktree gitdir and runtime/secret masks last', () => {
    const base = makeTempDir('openpi-bwrap-unit-')
    const repo = path.join(base, 'repo')
    const commonGit = path.join(repo, '.git')
    const worktreeGit = path.join(commonGit, 'worktrees', 'wt')
    const ws = path.join(base, 'wt')
    const sbTmp = path.join(base, 'sb-tmp')
    const home = path.join(base, 'home')
    const userData = path.join(base, 'userData')
    const runtimeDir = path.join(ws, '.xdg-run')

    for (const d of [worktreeGit, ws, sbTmp, path.join(home, '.ssh'), userData, runtimeDir]) {
      fs.mkdirSync(d, { recursive: true })
    }
    const dotGitFile = path.join(ws, '.git')
    fs.writeFileSync(dotGitFile, `gitdir: ${worktreeGit}\n`)
    fs.writeFileSync(path.join(worktreeGit, 'commondir'), '../..\n')
    fs.writeFileSync(path.join(ws, '.env'), 'SECRET=1\n')
    fs.writeFileSync(path.join(ws, '.env.example'), 'SAFE=1\n')
    fs.writeFileSync(path.join(ws, 'id_rsa'), 'PRIVATE\n')
    fs.writeFileSync(path.join(home, '.ssh', 'id_rsa'), 'HOME_KEY\n')
    fs.writeFileSync(path.join(home, '.npmrc'), 'token=abc\n')
    registerHardProtectedRoots([userData])

    const args = buildLinuxBwrapArgs({
      workspacePath: ws,
      sandboxTmpDir: sbTmp,
      homeDir: home,
      uid: null,
      xdgRuntimeDir: runtimeDir,
    })

    const idxTmpfsTmp = indexOfPair(args, '--tmpfs', '/tmp')
    const idxRuntime = indexOfPair(args, '--tmpfs', runtimeDir)
    const idxWsBind = indexOfTriple(args, '--bind', ws, ws)
    const idxTmpBind = indexOfTriple(args, '--bind', sbTmp, sbTmp)
    const idxCommonGit = indexOfTriple(args, '--ro-bind', commonGit, commonGit)
    const idxDotGitFile = indexOfTriple(args, '--ro-bind', dotGitFile, dotGitFile)
    const idxUserData = indexOfPair(args, '--tmpfs', userData)
    const idxSshDir = indexOfPair(args, '--tmpfs', path.join(home, '.ssh'))
    const idxWsEnv = indexOfTriple(args, '--ro-bind', '/dev/null', path.join(ws, '.env'))
    const idxWsKey = indexOfTriple(args, '--ro-bind', '/dev/null', path.join(ws, 'id_rsa'))
    const idxNpmrc = indexOfTriple(args, '--ro-bind', '/dev/null', path.join(home, '.npmrc'))

    expect(idxTmpfsTmp).toBeGreaterThan(-1)
    expect(idxWsBind).toBeGreaterThan(idxTmpfsTmp)
    expect(idxTmpBind).toBeGreaterThan(idxTmpfsTmp)
    expect(idxCommonGit).toBeGreaterThan(Math.max(idxWsBind, idxTmpBind))
    expect(idxDotGitFile).toBeGreaterThan(idxCommonGit)
    // worktreeGit is inside commonGit so it is collapsed (no child-before-parent error)
    expect(indexOfTriple(args, '--ro-bind', worktreeGit, worktreeGit)).toBe(-1)
    // Phase 4 masks (runtime socket dir inside ws, userData, ~/.ssh, secret files) come LAST
    expect(idxRuntime).toBeGreaterThan(idxDotGitFile)
    expect(idxUserData).toBeGreaterThan(idxDotGitFile)
    expect(idxSshDir).toBeGreaterThan(idxDotGitFile)
    // ~/.ssh/id_rsa is skipped because ~/.ssh is already --tmpfs masked
    expect(indexOfTriple(args, '--ro-bind', '/dev/null', path.join(home, '.ssh', 'id_rsa'))).toBe(
      -1
    )
    expect(idxWsEnv).toBeGreaterThan(idxSshDir)
    expect(idxWsKey).toBeGreaterThan(idxSshDir)
    expect(idxNpmrc).toBeGreaterThan(idxSshDir)
    // Safe .env.example must NOT be masked
    expect(indexOfTriple(args, '--ro-bind', '/dev/null', path.join(ws, '.env.example'))).toBe(-1)
    expect(args).toContain('--cap-drop')
    expect(args).toContain('--unshare-pid')
    expect(args).toContain('--die-with-parent')
  })

  it('skips /dev/null symlinks, dangling .env symlinks, and .env -> .env.example safely', () => {
    const base = makeTempDir('openpi-bwrap-sym-')
    const ws = path.join(base, 'ws')
    const sbTmp = path.join(base, 'sb-tmp')
    const home = path.join(base, 'home')
    for (const d of [ws, sbTmp, home]) fs.mkdirSync(d, { recursive: true })

    fs.symlinkSync('/dev/null', path.join(home, '.bash_history'))
    fs.symlinkSync(path.join(ws, 'does-not-exist'), path.join(ws, '.env.local'))
    fs.writeFileSync(path.join(ws, '.env.example'), 'TEMPLATE=1\n')
    fs.symlinkSync(path.join(ws, '.env.example'), path.join(ws, '.env'))

    const args = buildLinuxBwrapArgs({
      workspacePath: ws,
      sandboxTmpDir: sbTmp,
      homeDir: home,
      uid: null,
      xdgRuntimeDir: null,
    })

    expect(indexOfTriple(args, '--ro-bind', '/dev/null', '/dev/null')).toBe(-1)
    expect(indexOfTriple(args, '--ro-bind', '/dev/null', path.join(ws, '.env.local'))).toBe(-1)
    expect(indexOfTriple(args, '--ro-bind', '/dev/null', path.join(ws, '.env.example'))).toBe(-1)
  })

  it('uses BFS so shallow .env files are found before deep subtrees hit maxEntries', () => {
    const ws = makeTempDir('openpi-bwrap-bfs-')
    const deepBigDir = path.join(ws, 'aaa-huge', 'deep')
    const pkgDir = path.join(ws, 'zzz-pkg')
    const nestedGit = path.join(ws, 'sub', '.git')
    const nodeMods = path.join(ws, 'node_modules', 'dep')
    for (const d of [deepBigDir, pkgDir, nestedGit, nodeMods]) fs.mkdirSync(d, { recursive: true })
    for (let i = 0; i < 40; i += 1) {
      fs.writeFileSync(path.join(deepBigDir, `f-${String(i).padStart(3, '0')}.txt`), 'x')
    }
    fs.writeFileSync(path.join(ws, '.env'), 'ROOT=1')
    fs.writeFileSync(path.join(pkgDir, '.env.production'), 'PROD=1')
    fs.writeFileSync(path.join(nodeMods, '.env'), 'IGNORED=1')

    const scan = scanWorkspaceLinuxSecrets(ws, { maxDepth: 3, maxEntries: 25 })
    expect(scan.secretFiles).toContain(path.join(ws, '.env'))
    expect(scan.secretFiles).toContain(path.join(pkgDir, '.env.production'))
    expect(scan.secretFiles).not.toContain(path.join(nodeMods, '.env'))
    expect(scan.nestedGitDirs).toContain(nestedGit)
  })

  it('mounts workspace read-only when readOnlyWorkspace is true and enforces shallowest-first Phase 3 ordering', () => {
    const base = makeTempDir('openpi-bwrap-ro-')
    const ws = path.join(base, 'ws')
    const sbTmp = path.join(ws, '.sb-tmp')
    const extraParent = path.join(base, 'extra')
    const extraChild = path.join(extraParent, 'sub')
    fs.mkdirSync(sbTmp, { recursive: true })
    fs.mkdirSync(extraChild, { recursive: true })

    const args = buildLinuxBwrapArgs({
      workspacePath: ws,
      sandboxTmpDir: sbTmp,
      homeDir: base,
      uid: null,
      xdgRuntimeDir: null,
      readOnlyWorkspace: true,
      extraWritableDirs: [base, extraChild, extraParent, path.join(base, 'missing')],
    })
    const idxWsRo = indexOfTriple(args, '--ro-bind', ws, ws)
    const idxTmpRw = indexOfTriple(args, '--bind', sbTmp, sbTmp)
    const idxExtraParent = indexOfTriple(args, '--bind', extraParent, extraParent)
    const idxExtraChild = indexOfTriple(args, '--bind', extraChild, extraChild)
    expect(idxWsRo).toBeGreaterThan(-1)
    expect(idxTmpRw).toBeGreaterThan(idxWsRo)
    expect(idxExtraParent).toBeGreaterThan(-1)
    expect(idxExtraChild).toBeGreaterThan(idxExtraParent)
    expect(indexOfTriple(args, '--bind', base, base)).toBe(-1)
    expect(
      indexOfTriple(args, '--bind', path.join(base, 'missing'), path.join(base, 'missing'))
    ).toBe(-1)
    expect(() =>
      buildLinuxBwrapArgs({
        workspacePath: ws,
        sandboxTmpDir: base,
        homeDir: base,
        uid: null,
        xdgRuntimeDir: null,
        readOnlyWorkspace: true,
      })
    ).toThrow(/shadowing read-only workspace/)
  })

  it('handles Linux probe inactive pass-through, active wrapping + fail-closed root, and ignores egressProxy on Linux', async () => {
    const ws = makeTempDir('openpi-bwrap-env-')
    const sbTmp = makeTempDir('openpi-bwrap-envtmp-')
    const fakeBwrap = path.join(sbTmp, 'fake-bwrap')
    fs.writeFileSync(fakeBwrap, '#!/bin/sh\nexit 0\n', { mode: 0o755 })

    const inner = new NodeExecutionEnv({ cwd: ws })
    const execSpy = vi.fn<ExecutionEnv['exec']>(async () => ({
      ok: true as const,
      value: { exitCode: 0 },
    }))
    const wrappedInner: ExecutionEnv = Object.assign(
      Object.create(Object.getPrototypeOf(inner)),
      inner,
      { exec: execSpy }
    )

    // 1. Inactive Linux probe -> honest pass-through
    const sbInactive = createSandboxedExecutionEnv(wrappedInner, {
      workspacePath: ws,
      platform: 'linux',
      probe: () => ({ active: false, backend: 'none', scope: 'none', reason: 'no bwrap' }),
    })
    const passRes = await sbInactive.exec('echo hi', undefined, BACKGROUND_CONTEXT)
    expect(passRes.ok).toBe(true)
    expect(execSpy).toHaveBeenCalledWith('echo hi', undefined, BACKGROUND_CONTEXT)

    // 2. Active Linux probe -> wraps in bwrap argv, preserves inner.cwd, and ignores egressProxy
    const subCwd = path.join(ws, 'sub')
    fs.mkdirSync(subCwd, { recursive: true })
    wrappedInner.cwd = subCwd
    const proxySpy: EgressProxyHandle = {
      isEnabled: () => true,
      ensureEndpoint: vi.fn(async () => ({ port: 51234, token: '0123456789abcdef01234567' })),
      stop: async () => undefined,
    }
    const sbActive = createSandboxedExecutionEnv(wrappedInner, {
      workspacePath: ws,
      baseTmpDir: sbTmp,
      platform: 'linux',
      bwrapPath: fakeBwrap,
      probe: () => ({ active: true, backend: 'linux-bwrap', scope: 'filesystem' }),
      egressProxy: proxySpy,
    })
    const wrappedRes = await sbActive.exec('echo ok', undefined, BACKGROUND_CONTEXT)
    expect(wrappedRes.ok).toBe(true)
    expect(proxySpy.ensureEndpoint).not.toHaveBeenCalled()
    const callArgv = execSpy.mock.calls[1]?.[0]
    expect(Array.isArray(callArgv)).toBe(true)
    if (Array.isArray(callArgv)) {
      expect(callArgv[0]).toBe(fakeBwrap)
      const chdirIdx = callArgv.indexOf('--chdir')
      expect(callArgv[chdirIdx + 1]).toBe(subCwd)
      expect(callArgv.slice(-3)).toEqual([expect.stringMatching(/sh$/), '-c', 'echo ok'])
    }

    // 3. Active Linux probe + root workspace -> fails closed without calling inner.exec
    const sbRoot = createSandboxedExecutionEnv(wrappedInner, {
      workspacePath: '/',
      platform: 'linux',
      bwrapPath: fakeBwrap,
      probe: () => ({ active: true, backend: 'linux-bwrap', scope: 'filesystem' }),
    })
    const rootRes = await sbRoot.exec('echo nope', undefined, BACKGROUND_CONTEXT)
    expect(rootRes.ok).toBe(false)
    expect(execSpy).toHaveBeenCalledTimes(2)

    // 4. Default probe caches repeated calls; localSandbox ignores networkEgress on Linux
    const firstDefault = probeLinuxSandbox()
    expect(probeLinuxSandbox()).toBe(firstDefault)
    expect(probeLinuxSandbox({ platform: 'darwin' }).active).toBe(false)
    const linuxStatus = probeLocalSandbox({
      platform: 'linux',
      networkEgress: true,
      linuxProbe: () => ({ active: true, backend: 'linux-bwrap', scope: 'filesystem' }),
    })
    expect(linuxStatus).toEqual({ active: true, backend: 'linux-bwrap', scope: 'filesystem' })
  })
})
