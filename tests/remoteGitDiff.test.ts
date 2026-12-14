import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Context } from '@earendil-works/chord/context'
import { ExecutionError } from '@earendil-works/pi-durable/env'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { parsePatchFiles } from '@pierre/diffs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_DIFF_PREVIEW_BYTES } from '../electron/git/gitPatchTruncate'
import { getRemoteGitFileDiff } from '../electron/git/remoteGit'
import { execRemoteGitBounded, GIT_TIMEOUT_SECONDS } from '../electron/git/remoteGitDiff'
import { listRemoteWorkspaceDir } from '../electron/ipc/remoteFiles'
import type { DurableMainHost } from '../electron/session/durableMainHost'
import { formatRemoteWorkspaceKey } from '../src/lib/workspaceLocation'
import { createTestRepo, type TestRepo } from './helpers/gitRepo'

const dirs: string[] = []
const repos: TestRepo[] = []

afterEach(() => {
  while (repos.length > 0) repos.pop()?.cleanup()
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('remoteGitDiff timeout, abort, and oversize bounds', () => {
  it('passes timeout in seconds and aborts remote exec when maxBytes is exceeded', async () => {
    const seenTimeouts: Array<number | undefined> = []
    let abortedInExec = false
    const env = {
      exec: async (
        _cmd: string | readonly string[],
        options: {
          timeout?: number
          onOutput?: (text: string, ctx: unknown, info: { stream: string }) => void
        },
        ctx: Context
      ) => {
        seenTimeouts.push(options.timeout)
        options.onOutput?.('@@ -0,0 +1,20 @@\n', ctx, { stream: 'stdout' })
        options.onOutput?.('+line 1\n+line 2\n', ctx, { stream: 'stdout' })
        abortedInExec = ctx.abortSignal?.aborted ?? false
        if (abortedInExec) {
          return { ok: false as const, error: new ExecutionError('aborted', 'aborted') }
        }
        return { ok: true as const, value: { exitCode: 0 } }
      },
    }
    const res = await execRemoteGitBounded(
      // SAFETY: execRemoteGitBounded only calls env.exec.
      { env: env as never, cwd: '/srv/app', workspaceCwd: '/srv/app' },
      ['diff'],
      25,
      { truncatePatch: true }
    )
    expect(seenTimeouts).toEqual([GIT_TIMEOUT_SECONDS])
    expect(GIT_TIMEOUT_SECONDS).toBe(15)
    expect(abortedInExec).toBe(true)
    expect(res.ok).toBe(true)
    expect(res.truncated).toBe(true)
    expect(Buffer.byteLength(res.stdout, 'utf8')).toBeLessThanOrEqual(25)
  })

  it('does not mask non-abort exec failures after truncation', async () => {
    const env = {
      exec: async (
        _cmd: string | readonly string[],
        options: { onOutput?: (text: string, ctx: unknown, info: { stream: string }) => void },
        ctx: Context
      ) => {
        options.onOutput?.('@@ -0,0 +1,20 @@\n+line 1\n+line 2\n', ctx, { stream: 'stdout' })
        return { ok: false as const, error: new ExecutionError('timeout', 'timeout:15') }
      },
    }
    const res = await execRemoteGitBounded(
      // SAFETY: execRemoteGitBounded only calls env.exec.
      { env: env as never, cwd: '/srv/app', workspaceCwd: '/srv/app' },
      ['diff'],
      25,
      { truncatePatch: true }
    )
    expect(res.ok).toBe(false)
    expect(res.truncated).toBe(true)
  })

  it('previews oversize remote untracked files via openBinaryReader({ noFollow: true })', async () => {
    const content = 'line\n'.repeat(130_000)
    const totalBytes = Buffer.byteLength(content, 'utf8')
    const readTextFile = vi.fn(async () => ({ ok: true as const, value: 'must-not-read' }))
    const openBinaryReader = vi.fn(async () => ({
      ok: true as const,
      value: {
        read: async (offset: number, length: number) => ({
          ok: true as const,
          value: Buffer.from(content, 'utf8').subarray(offset, offset + length),
        }),
        close: vi.fn(async () => undefined),
      },
    }))
    const host = {
      getRemoteExecutionEnv: async () => ({
        canonicalPath: async (p: string) => ({ ok: true as const, value: p }),
        fileInfo: async () => ({
          ok: true as const,
          value: { kind: 'file', name: 'huge.log', size: totalBytes, mtimeMs: 1 },
        }),
        readTextFile,
        openBinaryReader,
        exec: async (
          command: string | readonly string[],
          options?: { onOutput?: (text: string, ctx: unknown, info: { stream: string }) => void }
        ) => {
          const argv = Array.isArray(command) ? command : [command]
          const args = argv.slice(1)
          if (args[0] === 'status' && args.includes('huge.log')) {
            options?.onOutput?.('?? huge.log\n', {}, { stream: 'stdout' })
            return { ok: true as const, value: { exitCode: 0 } }
          }
          if (args[0] === 'diff') return { ok: true as const, value: { exitCode: 0 } }
          return { ok: true as const, value: { exitCode: 1 } }
        },
      }),
    } as unknown as DurableMainHost

    const diff = await getRemoteGitFileDiff(host, 'ssh://prod-box//srv/app', 'huge.log', {
      scope: 'auto',
    })
    expect(diff.isNew).toBe(true)
    expect(diff.truncatedFromBytes).toBe(totalBytes)
    expect(Buffer.byteLength(diff.newContent ?? '', 'utf8')).toBeLessThanOrEqual(
      MAX_DIFF_PREVIEW_BYTES
    )
    expect(readTextFile).not.toHaveBeenCalled()
    expect(openBinaryReader).toHaveBeenCalledWith(
      '/srv/app/huge.log',
      { noFollow: true },
      expect.anything()
    )
  })
})

describe('real NodeExecutionEnv boundary for remote Git and remote LIST_DIRECTORY', () => {
  it('reads oversize untracked and staged diffs against real NodeExecutionEnv + git repo', async () => {
    const repo = await createTestRepo({ 'init.txt': 'ok\n' })
    repos.push(repo)
    const bigUntracked = 'untracked-line\n'.repeat(45_000)
    const bigStaged =
      Array.from({ length: 6_000 }, (_, i) => `staged ${i} ${'x'.repeat(90)}`).join('\n') + '\n'
    repo.write('big-untracked.log', bigUntracked)
    repo.write('big-staged.log', bigStaged)
    await repo.git.add('big-staged.log')

    const env = new NodeExecutionEnv({ cwd: repo.cwd })
    const host = { getRemoteExecutionEnv: async () => env } as unknown as DurableMainHost
    const key = formatRemoteWorkspaceKey('local', repo.cwd)
    try {
      const untracked = await getRemoteGitFileDiff(host, key, 'big-untracked.log', {
        scope: 'auto',
      })
      expect(untracked.isNew).toBe(true)
      expect(untracked.truncatedFromBytes).toBe(Buffer.byteLength(bigUntracked, 'utf8'))
      expect(untracked.newContent?.startsWith('untracked-line\n')).toBe(true)
      expect(Buffer.byteLength(untracked.newContent ?? '', 'utf8')).toBeLessThanOrEqual(
        MAX_DIFF_PREVIEW_BYTES
      )

      const staged = await getRemoteGitFileDiff(host, key, 'big-staged.log', { scope: 'staged' })
      expect(staged.rawPatch.length).toBeGreaterThan(0)
      expect(Buffer.byteLength(staged.rawPatch, 'utf8')).toBeLessThanOrEqual(MAX_DIFF_PREVIEW_BYTES)
      expect(parsePatchFiles(staged.rawPatch)[0]?.files[0]?.hunks.length).toBeGreaterThan(0)
      expect(staged.truncatedFromBytes).toBe(Buffer.byteLength(bigStaged, 'utf8'))
      expect(staged.oldContent).toBeUndefined()
      expect(staged.newContent).toBeUndefined()
    } finally {
      await env.cleanup({} as Context)
    }
  }, 20_000)

  it('lists contained symlinks and drops escaping/broken/non-md symlinks with real NodeExecutionEnv', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-rfiles-ws-'))
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-rfiles-out-'))
    dirs.push(workspace, outside)

    fs.mkdirSync(path.join(workspace, 'docs'))
    fs.writeFileSync(path.join(workspace, 'docs', 'note.md'), '# note')
    fs.writeFileSync(path.join(workspace, 'run.sh'), '#!/bin/sh\n')
    fs.writeFileSync(path.join(outside, 'secret.md'), '# secret')
    fs.symlinkSync(path.join(workspace, 'docs', 'note.md'), path.join(workspace, 'alias.md'))
    fs.symlinkSync(path.join(workspace, 'docs'), path.join(workspace, 'linked-docs'))
    fs.symlinkSync(path.join(workspace, 'run.sh'), path.join(workspace, 'alias.sh'))
    fs.symlinkSync(path.join(outside, 'secret.md'), path.join(workspace, 'escape.md'))
    fs.symlinkSync(outside, path.join(workspace, 'escape-dir'))
    fs.symlinkSync(path.join(workspace, 'missing.md'), path.join(workspace, 'broken.md'))

    const env = new NodeExecutionEnv({ cwd: workspace })
    const host = { getRemoteExecutionEnv: async () => env } as unknown as DurableMainHost
    try {
      const entries = await listRemoteWorkspaceDir(
        host,
        formatRemoteWorkspaceKey('local', workspace),
        '.'
      )
      expect(entries.map((e) => `${e.name}:${e.isDirectory}`).sort()).toEqual([
        'alias.md:false',
        'docs:true',
        'linked-docs:true',
      ])
    } finally {
      await env.cleanup({} as Context)
    }
  }, 20_000)
})
