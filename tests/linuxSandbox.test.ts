import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildLinuxBwrapArgs } from '../server/services/linuxSandbox'
import { scanWorkspaceLinuxSecrets } from '../server/services/linuxSandboxScan'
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

const roNull = (args: readonly string[], p: string) =>
  indexOfTriple(args, '--ro-bind', '/dev/null', p)
const roBind = (args: readonly string[], p: string) => indexOfTriple(args, '--ro-bind', p, p)
const rwBind = (args: readonly string[], p: string) => indexOfTriple(args, '--bind', p, p)

afterEach(() => {
  clearHardProtectedRoots()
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
    fs.mkdirSync(path.join(commonGit, 'objects'), { recursive: true })
    fs.writeFileSync(path.join(commonGit, 'HEAD'), 'ref: refs/heads/main\n')
    fs.writeFileSync(path.join(worktreeGit, 'HEAD'), 'ref: refs/heads/wt\n')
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
    const idxWsBind = rwBind(args, ws)
    const idxTmpBind = rwBind(args, sbTmp)
    const idxCommonGit = roBind(args, commonGit)
    const idxDotGitFile = roBind(args, dotGitFile)
    const idxUserData = indexOfPair(args, '--tmpfs', userData)
    const idxSshDir = indexOfPair(args, '--tmpfs', path.join(home, '.ssh'))
    const idxWsEnv = roNull(args, path.join(ws, '.env'))
    const idxWsKey = roNull(args, path.join(ws, 'id_rsa'))
    const idxNpmrc = roNull(args, path.join(home, '.npmrc'))

    expect(idxTmpfsTmp).toBeGreaterThan(-1)
    expect(idxWsBind).toBeGreaterThan(idxTmpfsTmp)
    expect(idxTmpBind).toBeGreaterThan(idxTmpfsTmp)
    expect(idxCommonGit).toBeGreaterThan(Math.max(idxWsBind, idxTmpBind))
    expect(idxDotGitFile).toBeGreaterThan(idxCommonGit)
    expect(roBind(args, worktreeGit)).toBe(-1)
    expect(idxRuntime).toBeGreaterThan(idxDotGitFile)
    expect(idxUserData).toBeGreaterThan(idxDotGitFile)
    expect(idxSshDir).toBeGreaterThan(idxDotGitFile)
    expect(roNull(args, path.join(home, '.ssh', 'id_rsa'))).toBe(-1)
    expect(idxWsEnv).toBeGreaterThan(idxSshDir)
    expect(idxWsKey).toBeGreaterThan(idxSshDir)
    expect(idxNpmrc).toBeGreaterThan(idxSshDir)
    expect(roNull(args, path.join(ws, '.env.example'))).toBe(-1)
    expect(args).toContain('--cap-drop')
    expect(args).toContain('--unshare-pid')
    expect(args).toContain('--die-with-parent')
  })

  it('skips /dev/null symlinks, dangling .env symlinks, and .env -> .env.example safely', () => {
    const base = makeTempDir('openpi-bwrap-sym-')
    const [ws, sbTmp, home] = ['ws', 'sb-tmp', 'home'].map((n) => path.join(base, n))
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
    expect(roNull(args, '/dev/null')).toBe(-1)
    expect(roNull(args, path.join(ws, '.env.local'))).toBe(-1)
    expect(roNull(args, path.join(ws, '.env.example'))).toBe(-1)
  })

  it('uses BFS so shallow .env files and nested .git pointer targets are found before deep subtrees hit maxEntries', () => {
    const ws = makeTempDir('openpi-bwrap-bfs-')
    const deepBigDir = path.join(ws, 'aaa-huge', 'deep')
    const pkgDir = path.join(ws, 'zzz-pkg')
    const nestedGit = path.join(ws, 'sub', '.git')
    const nestedWt = path.join(ws, 'sub-wt')
    const nestedStore = path.join(ws, 'store-git')
    const nodeMods = path.join(ws, 'node_modules', 'dep')
    for (const d of [deepBigDir, pkgDir, nestedGit, nestedWt, nestedStore, nodeMods]) {
      fs.mkdirSync(d, { recursive: true })
    }
    fs.mkdirSync(path.join(nestedStore, 'objects'), { recursive: true })
    fs.writeFileSync(path.join(nestedStore, 'HEAD'), 'ref: refs/heads/main\n')
    fs.writeFileSync(path.join(nestedWt, '.git'), `gitdir: ${nestedStore}\n`)
    for (let i = 0; i < 40; i += 1) {
      fs.writeFileSync(path.join(deepBigDir, `f-${String(i).padStart(3, '0')}.txt`), 'x')
    }
    fs.writeFileSync(path.join(ws, '.env'), 'ROOT=1')
    fs.writeFileSync(path.join(pkgDir, '.env.production'), 'PROD=1')
    fs.writeFileSync(path.join(nodeMods, '.env'), 'IGNORED=1')

    const scan = scanWorkspaceLinuxSecrets(ws, { maxDepth: 3, maxEntries: 30 })
    expect(scan.secretFiles).toContain(path.join(ws, '.env'))
    expect(scan.secretFiles).toContain(path.join(pkgDir, '.env.production'))
    expect(scan.secretFiles).not.toContain(path.join(nodeMods, '.env'))
    expect(scan.nestedGitDirs).toContain(nestedGit)
    expect(scan.nestedGitFiles).toContain(path.join(nestedWt, '.git'))
    expect(scan.nestedGitDirs).toContain(nestedStore)
  })

  it('enforces Phase 2 shallowest-first ordering, readOnlyWorkspace guards, and ancestor runtime dir masking', () => {
    const outer = makeTempDir('openpi-bwrap-ro-')
    const base = path.join(outer, 'run')
    const ws = path.join(base, 'ws')
    const sbTmp = path.join(ws, '.sb-tmp')
    const extraParent = path.join(base, 'extra')
    const extraChild = path.join(extraParent, 'sub')
    for (const d of [sbTmp, extraChild]) fs.mkdirSync(d, { recursive: true })

    const roArgs = buildLinuxBwrapArgs({
      workspacePath: ws,
      sandboxTmpDir: sbTmp,
      homeDir: outer,
      uid: null,
      xdgRuntimeDir: null,
      readOnlyWorkspace: true,
      extraWritableDirs: [base, extraChild, extraParent, path.join(base, 'missing')],
    })
    const idxWsRo = roBind(roArgs, ws)
    expect(idxWsRo).toBeGreaterThan(-1)
    expect(rwBind(roArgs, sbTmp)).toBeGreaterThan(idxWsRo)
    expect(rwBind(roArgs, extraChild)).toBeGreaterThan(rwBind(roArgs, extraParent))
    expect(rwBind(roArgs, base)).toBe(-1)
    expect(rwBind(roArgs, path.join(base, 'missing'))).toBe(-1)

    // With readOnlyWorkspace: false, preBind runtime dir still blocks ancestor/self extraWritableDirs,
    // falls back --chdir from masked sibling to ws, and emits --tmpfs base exactly once (before ws).
    const rwArgs = buildLinuxBwrapArgs({
      workspacePath: ws,
      sandboxTmpDir: sbTmp,
      cwd: base,
      homeDir: outer,
      uid: null,
      xdgRuntimeDir: base,
      extraWritableDirs: [base, outer],
    })
    const idxRunPre = indexOfPair(rwArgs, '--tmpfs', base)
    expect(idxRunPre).toBeGreaterThan(-1)
    expect(rwBind(rwArgs, ws)).toBeGreaterThan(idxRunPre)
    expect(rwArgs.filter((a, i) => a === '--tmpfs' && rwArgs[i + 1] === base)).toHaveLength(1)
    expect(rwBind(rwArgs, base)).toBe(-1)
    expect(rwBind(rwArgs, outer)).toBe(-1)
    expect(rwArgs[rwArgs.indexOf('--chdir') + 1]).toBe(ws)

    const mustThrow = (opts: Parameters<typeof buildLinuxBwrapArgs>[0], re: RegExp) =>
      expect(() => buildLinuxBwrapArgs(opts)).toThrow(re)
    mustThrow(
      {
        workspacePath: ws,
        sandboxTmpDir: base,
        uid: null,
        xdgRuntimeDir: null,
        readOnlyWorkspace: true,
      },
      /shadowing read-only workspace/
    )
    mustThrow(
      { workspacePath: base, sandboxTmpDir: sbTmp, uid: null, xdgRuntimeDir: base },
      /runtime socket directory/
    )
    mustThrow(
      { workspacePath: ws, sandboxTmpDir: base, uid: null, xdgRuntimeDir: base },
      /runtime socket directory/
    )
    mustThrow(
      { workspacePath: outer, sandboxTmpDir: sbTmp, uid: null, xdgRuntimeDir: base },
      /runtime socket directory/
    )
  })
})
