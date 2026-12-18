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
import {
  isSafeRoGitBindTarget,
  scanWorkspaceLinuxSecrets,
} from '../electron/services/linuxSandboxScan'
import {
  probeLocalSandbox,
  resetLocalSandboxProbesForTests,
} from '../electron/services/localSandbox'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function hasRoBind(args: readonly string[], target: string): boolean {
  for (let i = 0; i < args.length - 2; i += 1) {
    if (args[i] === '--ro-bind' && args[i + 1] === target && args[i + 2] === target) return true
  }
  return false
}

afterEach(() => {
  resetLinuxSandboxProbeForTests()
  resetLocalSandboxProbesForTests()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('Linux SandboxedExecutionEnv & localSandbox dispatcher', () => {
  it('handles Linux probe inactive pass-through, active wrapping + fail-closed root, and ignores egressProxy on Linux', async () => {
    const ws = makeTempDir('openpi-bwrap-env-')
    const sbTmp = makeTempDir('openpi-bwrap-envtmp-')
    const fakeBwrap = path.join(sbTmp, 'fake-bwrap')
    fs.writeFileSync(fakeBwrap, '#!/bin/sh\nexit 0\n', { mode: 0o755 })

    const activeProbe = () => ({
      active: true,
      backend: 'linux-bwrap' as const,
      scope: 'filesystem' as const,
    })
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
    expect((await sbInactive.exec('echo hi', undefined, BACKGROUND_CONTEXT)).ok).toBe(true)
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
      probe: activeProbe,
      egressProxy: proxySpy,
    })
    expect((await sbActive.exec('echo ok', undefined, BACKGROUND_CONTEXT)).ok).toBe(true)
    expect(proxySpy.ensureEndpoint).not.toHaveBeenCalled()
    const callArgv = execSpy.mock.calls[1]?.[0]
    expect(Array.isArray(callArgv)).toBe(true)
    if (Array.isArray(callArgv)) {
      expect(callArgv[0]).toBe(fakeBwrap)
      expect(callArgv[callArgv.indexOf('--chdir') + 1]).toBe(subCwd)
      expect(callArgv.slice(-3)).toEqual([expect.stringMatching(/sh$/), '-c', 'echo ok'])
    }

    // 3. Active Linux probe + root workspace -> fails closed without calling inner.exec
    const sbRoot = createSandboxedExecutionEnv(wrappedInner, {
      workspacePath: '/',
      platform: 'linux',
      bwrapPath: fakeBwrap,
      probe: activeProbe,
    })
    expect((await sbRoot.exec('echo nope', undefined, BACKGROUND_CONTEXT)).ok).toBe(false)
    expect(execSpy).toHaveBeenCalledTimes(2)

    // 4. Default probe caches repeated calls; localSandbox ignores networkEgress on Linux
    const firstDefault = probeLinuxSandbox()
    expect(probeLinuxSandbox()).toBe(firstDefault)
    expect(probeLinuxSandbox({ platform: 'darwin' }).active).toBe(false)
    expect(
      probeLocalSandbox({ platform: 'linux', networkEgress: true, linuxProbe: activeProbe })
    ).toEqual({ active: true, backend: 'linux-bwrap', scope: 'filesystem' })
  })

  it('rejects hostile .git pointers/symlinks targeting outside dirs, /proc, /tmp, or preBind runtime dirs', () => {
    const outer = makeTempDir('openpi-bwrap-gitpwn-')
    const runtime = path.join(outer, 'run')
    const runtimeSibling = path.join(runtime, 'other')
    const outsideRepo = path.join(outer, 'outside-repo')
    const outsideFile = path.join(outer, 'outside-file')
    const ws = path.join(runtime, 'ws')
    const sbTmp = path.join(outer, 'sb-tmp')
    const [pwnPtr, pwnSymDir, pwnSymFile, pwnSelf] = ['ptr', 'sym-d', 'sym-f', 'self'].map((n) =>
      path.join(ws, n)
    )
    for (const d of [
      runtimeSibling,
      outsideRepo,
      ws,
      sbTmp,
      pwnPtr,
      pwnSymDir,
      pwnSymFile,
      pwnSelf,
    ]) {
      fs.mkdirSync(d, { recursive: true })
    }
    fs.mkdirSync(path.join(outsideRepo, 'objects'), { recursive: true })
    fs.writeFileSync(path.join(outsideRepo, 'HEAD'), 'ref: refs/heads/main\n')
    fs.writeFileSync(outsideFile, 'outside\n')
    fs.writeFileSync(path.join(pwnPtr, '.git'), `gitdir: ${outsideRepo}\n`)
    fs.symlinkSync(outsideRepo, path.join(pwnSymDir, '.git'))
    fs.symlinkSync(outsideFile, path.join(pwnSymFile, '.git'))
    fs.symlinkSync(ws, path.join(pwnSelf, '.git'))

    // Fix 1: scanner strictly confines nested .git dirs/files/pointer targets inside ws (and != ws).
    const scan = scanWorkspaceLinuxSecrets(ws)
    expect(scan.nestedGitDirs).toEqual([])
    expect(scan.nestedGitFiles).toEqual([path.join(pwnPtr, '.git')])

    const args = buildLinuxBwrapArgs({
      workspacePath: ws,
      sandboxTmpDir: sbTmp,
      homeDir: outer,
      uid: null,
      xdgRuntimeDir: runtime,
      gitDirs: ['/proc', '/tmp', outer, runtime, runtimeSibling],
      dotGitFile: outsideFile,
    })
    const canonicalTmp = fs.existsSync('/tmp') ? fs.realpathSync('/tmp') : '/tmp'
    for (const p of [
      '/proc',
      '/tmp',
      canonicalTmp,
      outer,
      runtime,
      runtimeSibling,
      outsideRepo,
      outsideFile,
    ]) {
      expect(hasRoBind(args, p)).toBe(false)
    }

    // Fix 2: direct coverage of every isSafeRoGitBindTarget guard branch (including /proc & /tmp).
    const ctxOut = {
      canonicalWs: '/work/app',
      ephemeralTmpRoots: ['/tmp', '/var/tmp'],
      preBindRuntimeDirs: ['/run/user/1000'],
    }
    expect(isSafeRoGitBindTarget('/proc', 'dir', ctxOut)).toBe(false)
    expect(isSafeRoGitBindTarget('/proc/1', 'dir', ctxOut)).toBe(false)
    expect(isSafeRoGitBindTarget('/etc/passwd', 'file', ctxOut)).toBe(false)
    expect(isSafeRoGitBindTarget('/var', 'dir', ctxOut)).toBe(false)
    expect(isSafeRoGitBindTarget('/run/user', 'dir', ctxOut)).toBe(false)
    expect(isSafeRoGitBindTarget('/run/user/1000/bus', 'dir', ctxOut)).toBe(false)
    expect(isSafeRoGitBindTarget('/tmp/other', 'dir', ctxOut)).toBe(false)
    const ctxCrossTmp = {
      canonicalWs: '/work/app',
      ephemeralTmpRoots: [outer],
      preBindRuntimeDirs: [],
    }
    expect(isSafeRoGitBindTarget(runtimeSibling, 'dir', ctxCrossTmp)).toBe(false)
    expect(isSafeRoGitBindTarget(outsideRepo, 'dir', ctxCrossTmp)).toBe(true)
  })
})
