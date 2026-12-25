import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, describe, expect, it } from 'vitest'
import { buildDaemonRpcDispatcher } from '../daemon/rpc'
import { isRemoteReadBlocked } from '../daemon/rpc/fileHelpers'
import {
  sanitizeGitFileDiff,
  stripProtectedPatchSections,
  unquoteGitPath,
} from '../daemon/rpc/gitPatchFilter'
import { createDaemonUiEventController } from '../daemon/runtimeUiEvents'
import { GateRegistry } from '../server/remote/gates'
import { openPermissionStore } from '../server/services/permissionStore'
import type { DurableMainHost } from '../server/session/durableMainTypes'
import { createNotificationStore } from '../server/session/notificationStore'
import { SessionIndexStore } from '../server/session/sessionIndex'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

describe('daemon git patch filter and protected read boundaries', () => {
  it('unquotes git C-style escapes and octal UTF-8 sequences without trimming unquoted spaces', () => {
    expect(unquoteGitPath('"a/foo\\" bar\\t.env"')).toBe('a/foo" bar\t.env')
    expect(unquoteGitPath('"caf\\303\\251.txt"')).toBe('café.txt')
    expect(unquoteGitPath('plain/path.ts')).toBe('plain/path.ts')
    expect(unquoteGitPath('.env.example ')).toBe('.env.example ')
    expect(unquoteGitPath(' lead.txt')).toBe(' lead.txt')
  })

  it('strips diff --cc trailing-space protected paths, preserves 4-@ safe octopus diffs, and resets metadata', () => {
    const ws = path.resolve(os.tmpdir(), 'openpi-cc-ws')
    const trailingTabDiff = [
      'diff --git a/.env.example  b/.env.example ',
      '--- a/.env.example \t',
      '+++ b/.env.example \t',
      '@@ -1 +1 @@',
      '+TAB_SECRET=1',
    ].join('\n')
    expect(stripProtectedPatchSections(trailingTabDiff, ws)).toEqual({
      rawPatch: '',
      modified: true,
    })

    const trailingSpacePatch = [
      'diff --cc .env.example ',
      'index 1111111,2222222..0000000',
      '--- a/.env.example ',
      '+++ b/.env.example ',
      '@@@ -1,1 -1,1 +1,5 @@@',
      '+TOP_SECRET_VALUE=123',
    ].join('\n')
    const strippedTrailing = stripProtectedPatchSections(trailingSpacePatch, ws)
    expect(strippedTrailing.modified).toBe(true)
    expect(strippedTrailing.rawPatch).toBe('')

    const octopusSafePatch = [
      'diff --combined safe.txt',
      'index 1,2,3..4 100644',
      '--- a/safe.txt',
      '+++ b/safe.txt',
      '@@@@ -1 -1 -1 +1 @@@@',
      '+++ .env',
    ].join('\n')
    expect(stripProtectedPatchSections(octopusSafePatch, ws).modified).toBe(false)

    const combinedPatch = [
      'diff --cc .env',
      'index 1111111,2222222..0000000',
      '--- a/.env',
      '+++ b/.env',
      '@@@ -1,1 -1,1 +1,5 @@@',
      '++<<<<<<< HEAD',
      ' +SECRET_MAIN=1',
      '++=======',
      '+ SECRET_BRANCH=2',
      '++>>>>>>> branch',
      'diff --git a/README.md b/README.md',
      'index 3333333..4444444 100644',
      '--- a/README.md',
      '+++ b/README.md',
      '@@ -1 +1,2 @@',
      ' init',
      '+ok',
    ].join('\n')
    const stripped = stripProtectedPatchSections(combinedPatch, ws)
    expect(stripped.modified).toBe(true)
    expect(stripped.rawPatch).not.toContain('SECRET_MAIN')
    expect(stripped.rawPatch).not.toContain('SECRET_BRANCH')
    expect(stripped.rawPatch).toContain('diff --git a/README.md b/README.md')

    const sanitized = sanitizeGitFileDiff(ws, {
      path: '.env',
      rawPatch: 'diff --cc .env\n--- a/.env\n+++ b/.env\n@@@ -1 +1 @@@\n+SECRET=1\n',
      totalAdded: 1,
      totalRemoved: 0,
      isNew: true,
      isDeleted: true,
      oldContent: 'old',
      newContent: 'new',
      truncatedFromBytes: 99,
    })
    expect(sanitized).toEqual({
      path: '.env',
      rawPatch: '',
      totalAdded: 0,
      totalRemoved: 0,
      isNew: false,
      isDeleted: false,
      oldContent: undefined,
      newContent: undefined,
      truncatedFromBytes: undefined,
    })
  })

  it('blocks nested .pi/mcp.json, symlinks to .pi/mcp.json, commit/diff leaks, branch renames, and magic pathspecs', async () => {
    const root = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-patchfilter-'))
    )
    const quotedDir = process.platform === 'win32' ? 'café bar' : 'foo" bar'
    const dataDir = path.join(root, 'data')
    const agentDir = path.join(root, 'agent')
    const wsDir = path.join(root, 'repo')
    fs.mkdirSync(dataDir, { recursive: true })
    fs.mkdirSync(agentDir, { recursive: true })
    fs.mkdirSync(path.join(wsDir, '.pi'), { recursive: true })
    fs.mkdirSync(path.join(wsDir, 'packages', 'app', '.pi'), { recursive: true })
    fs.mkdirSync(path.join(wsDir, quotedDir), { recursive: true })

    git(wsDir, 'init', '-b', 'main')
    git(wsDir, 'config', 'user.email', 'test@example.com')
    git(wsDir, 'config', 'user.name', 'Test User')

    fs.writeFileSync(path.join(wsDir, 'README.md'), 'init\n')
    fs.writeFileSync(path.join(wsDir, '.env'), 'SECRET_ENV=1\n')
    git(wsDir, 'add', 'README.md', '.env')
    git(wsDir, 'commit', '-m', 'base')

    // Commit containing benign file + plain .pi/mcp.json + nested .pi/mcp.json + quoted path with \" and space.
    fs.writeFileSync(path.join(wsDir, 'README.md'), 'init\nbenign line\n')
    fs.writeFileSync(path.join(wsDir, '.pi', 'mcp.json'), '{"secret":"SECRET_MCP"}\n')
    fs.writeFileSync(
      path.join(wsDir, 'packages', 'app', '.pi', 'mcp.json'),
      '{"secret":"SECRET_NESTED_MCP"}\n'
    )
    fs.writeFileSync(path.join(wsDir, quotedDir, '.env'), 'SECRET_QUOTED=1\n')
    git(wsDir, 'add', '-A')
    git(wsDir, 'commit', '-m', 'mixed secrets')
    const mixedHash = git(wsDir, 'rev-parse', 'HEAD')

    // Branch renaming .env -> safe.txt.
    git(wsDir, 'checkout', '-b', 'rename-secret')
    git(wsDir, 'mv', '.env', 'safe.txt')
    git(wsDir, 'commit', '-m', 'rename env')

    // Uncommitted secret changes for git.diff checks + symlink to .pi/mcp.json.
    fs.writeFileSync(path.join(wsDir, '.env'), 'UNCOMMITTED_SECRET=1\n')
    fs.writeFileSync(path.join(wsDir, '.pi', 'mcp.json'), '{"secret":"UNCOMMITTED_MCP"}\n')
    fs.symlinkSync(path.join(wsDir, '.pi', 'mcp.json'), path.join(wsDir, 'alias.json'))

    // Dangling symlink at auto-copy destination for files.copy.
    fs.writeFileSync(path.join(wsDir, 'dup.txt'), 'copy-me\n')
    fs.symlinkSync(path.join(wsDir, 'missing-target'), path.join(wsDir, 'dup-copy.txt'))

    expect(isRemoteReadBlocked(path.join(wsDir, 'packages', 'app', '.pi', 'mcp.json'), wsDir)).toBe(
      true
    )
    expect(isRemoteReadBlocked(path.join(wsDir, 'alias.json'), wsDir)).toBe(true)

    const db = await openNodeSqliteDatabase(':memory:')
    await db.exec('PRAGMA foreign_keys = ON')
    const sessionIndex = await SessionIndexStore.open(db)
    await sessionIndex.upsertWorkspace(wsDir)
    const permissionStore = await openPermissionStore(db, sessionIndex)
    const notificationStore = createNotificationStore(db)
    const fakeHost = {
      egressProxy: { isEnabled: () => false },
      providers: { getProviders: () => [], getModels: () => [] },
    }
    const dispatcher = buildDaemonRpcDispatcher({
      agentDir,
      dataDir,
      version: '0.11.1',
      sessionIndex,
      permissionStore,
      notificationStore,
      // SAFETY: test double supplies only slices reached by tested git/file RPCs.
      host: fakeHost as unknown as DurableMainHost,
      uiEvents: createDaemonUiEventController(new GateRegistry()),
      isControlEnabled: () => true,
      resolveDeviceRole: async () => 'owner',
      onSessionIndexChanged: () => undefined,
      onNotificationsChanged: async () => undefined,
      onPermissionsChanged: () => undefined,
      db,
      isConversationAuthorized: async () => false,
    })

    cleanups.push(async () => {
      await db.close()
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    })

    const call = (method: string, params: Record<string, unknown>) =>
      dispatcher.dispatch(method, params, { deviceId: 1 })

    // Whole-commit diff must strip all 3 secrets and recompute counts from README.md only.
    const commitRes = await call('git.commitDiff', { cwd: wsDir, hash: mixedHash })
    expect(commitRes.status).toBe(200)
    const commitData = (
      commitRes.body as {
        ok: true
        data: { rawPatch: string; totalAdded: number; totalRemoved: number }
      }
    ).data
    expect(commitData.rawPatch).toContain('benign line')
    expect(commitData.rawPatch).not.toContain('SECRET_MCP')
    expect(commitData.rawPatch).not.toContain('SECRET_NESTED_MCP')
    expect(commitData.rawPatch).not.toContain('SECRET_QUOTED')
    expect(commitData.totalAdded).toBe(1)
    expect(commitData.totalRemoved).toBe(0)

    // Empty, dot, directory, and magic pathspecs rejected with 400.
    for (const badPath of ['', '.', '.pi', ':(glob)**/.en?']) {
      expect((await call('git.diff', { cwd: wsDir, path: badPath })).status).toBe(400)
    }
    for (const badPath of ['', '.']) {
      expect(
        (await call('git.commitDiff', { cwd: wsDir, hash: mixedHash, path: badPath })).status
      ).toBe(400)
    }

    // Branch diff must drop renamed protected file entry (`git mv .env safe.txt`) and return null when empty.
    const branchRes = await call('git.branchDiff', { cwd: wsDir, baseBranch: 'main' })
    expect(branchRes.status).toBe(200)
    const branchMap = (branchRes.body as { ok: true; data: Record<string, unknown> | null }).data
    expect(branchMap).toBeNull()

    // Staged rename (`git mv .env staged-safe.txt`) must omit staged-safe.txt while keeping benign staged file.
    fs.rmSync(path.join(wsDir, '.env'), { force: true })
    git(wsDir, 'checkout', '--', '.pi/mcp.json')
    git(wsDir, 'checkout', 'main')
    fs.writeFileSync(path.join(wsDir, 'benign-staged.txt'), 'ok\n')
    git(wsDir, 'add', 'benign-staged.txt')
    git(wsDir, 'config', 'diff.renames', 'false')
    git(wsDir, 'mv', '.env', 'staged-safe.txt')
    const stagedRes = await call('git.stagedDiff', { cwd: wsDir })
    expect(stagedRes.status).toBe(200)
    const stagedData = (stagedRes.body as { ok: true; data: Record<string, unknown> | null }).data
    expect(stagedData).not.toBeNull()
    expect(Object.keys(stagedData ?? {})).toContain('benign-staged.txt')
    expect(Object.keys(stagedData ?? {})).not.toContain('staged-safe.txt')
    expect(JSON.stringify(stagedData)).not.toContain('SECRET_ENV')
    git(wsDir, 'config', '--unset', 'diff.renames')
    git(wsDir, 'reset', 'HEAD', '--', 'benign-staged.txt')
    fs.rmSync(path.join(wsDir, 'benign-staged.txt'), { force: true })
    git(wsDir, 'mv', 'staged-safe.txt', '.env')
    fs.writeFileSync(path.join(wsDir, '.env'), 'UNCOMMITTED_SECRET=1\n')

    // Subfolder workspace cross-boundary rename (`git mv .env sub/moved-in.txt`) must be excluded.
    const subDir = path.join(wsDir, 'sub')
    fs.mkdirSync(subDir, { recursive: true })
    fs.writeFileSync(path.join(subDir, 'keep.txt'), 'keep\n')
    git(wsDir, 'add', 'sub/keep.txt')
    git(wsDir, 'config', 'diff.relative', 'true')
    git(wsDir, 'mv', '.env', 'sub/moved-in.txt')
    await sessionIndex.upsertWorkspace(subDir)
    const subRes = await call('git.stagedDiff', { cwd: subDir })
    expect(subRes.status).toBe(200)
    const subData = (subRes.body as { ok: true; data: Record<string, unknown> | null }).data
    expect(subData).not.toBeNull()
    expect(Object.keys(subData ?? {})).toContain('keep.txt')
    expect(Object.keys(subData ?? {})).not.toContain('moved-in.txt')
    expect(JSON.stringify(subData)).not.toContain('SECRET_ENV')
    git(wsDir, 'config', '--unset', 'diff.relative')
    git(wsDir, 'mv', 'sub/moved-in.txt', '.env')
    fs.writeFileSync(path.join(wsDir, '.env'), 'UNCOMMITTED_SECRET=1\n')

    // Unprefixed globs must not expand to `.env` or any conflicted file.
    for (const globPath of ['.en*', '*']) {
      const globRes = await call('git.diff', { cwd: wsDir, path: globPath })
      expect(globRes.status).toBe(200)
      expect(JSON.stringify(globRes.body)).not.toContain('SECRET_ENV')
      expect(JSON.stringify(globRes.body)).not.toContain('UNCOMMITTED_SECRET')
    }

    // Dangling symlink at dup-copy.txt must be skipped in auto-suffix copy loop.
    const copyRes = await call('files.copy', { cwd: wsDir, path: 'dup.txt' })
    expect(copyRes.status).toBe(200)
    expect(copyRes.body).toEqual({ ok: true, data: 'dup-copy1.txt' })
  }, 20_000)
})
