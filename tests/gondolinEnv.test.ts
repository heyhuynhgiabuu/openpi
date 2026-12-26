import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT, withCancel } from '@earendil-works/chord/context'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createGondolinExecutionEnv,
  type GondolinExecOutputChunk,
  type GondolinVmLike,
} from '../server/pi/durable/gondolinEnv'

const tempDirs: string[] = []

function makeTempWorkspace(): { root: string; workspace: string; outsideFile: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coca-gondolin-env-'))
  tempDirs.push(root)
  const workspace = path.join(root, 'worktree')
  const outsideFile = path.join(root, 'host-secret.txt')
  fs.mkdirSync(path.join(workspace, 'src'), { recursive: true })
  fs.writeFileSync(path.join(workspace, 'src', 'hello.ts'), 'export const x = 1\n', 'utf8')
  // Simulate a Git worktree `.git` pointer file and a `.env.local` secret file.
  fs.writeFileSync(path.join(workspace, '.git'), 'gitdir: /host/repo/.git/worktrees/wt\n', 'utf8')
  fs.writeFileSync(path.join(workspace, '.env.local'), 'SECRET=topsecret\n', 'utf8')
  fs.writeFileSync(path.join(workspace, '.env.example'), 'SECRET=\n', 'utf8')
  fs.writeFileSync(outsideFile, 'HOST_ONLY_DATA', 'utf8')
  fs.symlinkSync(outsideFile, path.join(workspace, 'escape-link.txt'))
  return { root, workspace, outsideFile }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('createGondolinExecutionEnv', () => {
  it('maps /workspace paths, blocks escapes/symlinks/.git/.env, hides shadowed entries, and enforces live readOnlyWorkspace', async () => {
    const { workspace, outsideFile } = makeTempWorkspace()
    let readOnly = false
    const inner = new NodeExecutionEnv({ cwd: workspace })
    const env = createGondolinExecutionEnv(inner, {
      conversationId: 42,
      workspacePath: workspace,
      isReadOnlyWorkspace: () => readOnly,
      getVm: async () => {
        throw new Error('VM not needed for FS tests')
      },
    })

    // Allowed reads via /workspace and relative paths.
    const byGuest = await env.readTextFile('/workspace/src/hello.ts', BACKGROUND_CONTEXT)
    expect(byGuest.ok && byGuest.value).toBe('export const x = 1\n')
    const byRel = await env.readTextFile('.env.example', BACKGROUND_CONTEXT)
    expect(byRel.ok && byRel.value).toBe('SECRET=\n')

    // Blocked reads: outside workspace, traversal, symlink escape, worktree .git file, .env.local.
    for (const blocked of [
      outsideFile,
      '/etc/passwd',
      '/workspace/../host-secret.txt',
      'escape-link.txt',
      '/workspace/.git',
      '.git',
      '.ENV.local',
      '/workspace/.env.local',
    ]) {
      const res = await env.readTextFile(blocked, BACKGROUND_CONTEXT)
      expect(res.ok, blocked).toBe(false)
      if (!res.ok) expect(res.error.code, blocked).toBe('permission_denied')
    }

    // listDir hides .git and .env.local while showing .env.example and src.
    const listed = await env.listDir('/workspace', BACKGROUND_CONTEXT)
    expect(listed.ok).toBe(true)
    if (listed.ok) {
      const names = listed.value.map((e) => e.name)
      expect(names).toContain('src')
      expect(names).toContain('.env.example')
      expect(names).not.toContain('.git')
      expect(names).not.toContain('.env.local')
    }

    // Host temp files are disabled.
    expect((await env.createTempDir('x', BACKGROUND_CONTEXT)).ok).toBe(false)
    expect((await env.createTempFile({}, BACKGROUND_CONTEXT)).ok).toBe(false)

    // Live readOnlyWorkspace blocks writes during plan phase and allows after flip.
    readOnly = true
    const blockedWrite = await env.writeFile('/workspace/src/new.ts', 'nope', BACKGROUND_CONTEXT)
    expect(blockedWrite.ok).toBe(false)
    readOnly = false
    const okWrite = await env.writeFile('/workspace/src/new.ts', 'ok', BACKGROUND_CONTEXT)
    expect(okWrite.ok).toBe(true)

    // Dangling symlinks targeting outside host files or .git/hooks MUST be rejected on write.
    const outsideNew = path.join(path.dirname(workspace), 'pwned-outside.txt')
    fs.symlinkSync(outsideNew, path.join(workspace, 'dangling-outside'))
    fs.symlinkSync(
      path.join(workspace, '.git', 'hooks', 'pre-commit'),
      path.join(workspace, 'dangling-git-hook')
    )
    const danglingOutsideRes = await env.writeFile(
      '/workspace/dangling-outside',
      'escaped',
      BACKGROUND_CONTEXT
    )
    expect(danglingOutsideRes.ok).toBe(false)
    if (!danglingOutsideRes.ok) expect(danglingOutsideRes.error.code).toBe('permission_denied')
    expect(fs.existsSync(outsideNew)).toBe(false)

    const danglingGitRes = await env.writeFile(
      '/workspace/dangling-git-hook',
      '#!/bin/sh\n',
      BACKGROUND_CONTEXT
    )
    expect(danglingGitRes.ok).toBe(false)
    if (!danglingGitRes.ok) expect(danglingGitRes.error.code).toBe('permission_denied')

    // Nested .env* directory paths (direct or via symlink) match VM ShadowProvider parity.
    fs.mkdirSync(path.join(workspace, '.env.dir'), { recursive: true })
    fs.writeFileSync(path.join(workspace, '.env.dir', 'token'), 'secret', 'utf8')
    fs.symlinkSync(path.join(workspace, '.env.dir'), path.join(workspace, 'env-link'))
    for (const p of [
      '/workspace/.env.dir/token',
      '/workspace/.env/secret',
      '/workspace/env-link/token',
    ]) {
      const readRes = await env.readTextFile(p, BACKGROUND_CONTEXT)
      expect(readRes.ok, `read ${p}`).toBe(false)
      if (!readRes.ok) expect(readRes.error.code, `read ${p}`).toBe('permission_denied')
      const writeRes = await env.writeFile(p, 'x', BACKGROUND_CONTEXT)
      expect(writeRes.ok, `write ${p}`).toBe(false)
      if (!writeRes.ok) expect(writeRes.error.code, `write ${p}`).toBe('permission_denied')
    }

    // Recursive remove rejects workspace root and any directory containing .git or .env* secrets.
    const rmRoot = await env.remove('/workspace', { recursive: true }, BACKGROUND_CONTEXT)
    expect(rmRoot.ok).toBe(false)
    if (!rmRoot.ok) expect(rmRoot.error.code).toBe('permission_denied')
    expect(fs.existsSync(path.join(workspace, '.git'))).toBe(true)
    expect(fs.existsSync(path.join(workspace, '.env.local'))).toBe(true)

    const subWithSecret = path.join(workspace, 'sub-secret')
    fs.mkdirSync(subWithSecret, { recursive: true })
    fs.writeFileSync(path.join(subWithSecret, '.env'), 'K=V\n', 'utf8')
    const rmSub = await env.remove('/workspace/sub-secret', { recursive: true }, BACKGROUND_CONTEXT)
    expect(rmSub.ok).toBe(false)
    if (!rmSub.ok) expect(rmSub.error.code).toBe('permission_denied')
    expect(fs.existsSync(path.join(subWithSecret, '.env'))).toBe(true)

    // Clean directory without shadowed descendants can still be recursively removed.
    const cleanDir = path.join(workspace, 'clean-dir')
    fs.mkdirSync(cleanDir, { recursive: true })
    fs.writeFileSync(path.join(cleanDir, 'a.txt'), 'ok', 'utf8')
    const rmClean = await env.remove(
      '/workspace/clean-dir',
      { recursive: true },
      BACKGROUND_CONTEXT
    )
    expect(rmClean.ok).toBe(true)
    expect(fs.existsSync(cleanDir)).toBe(false)

    // Symlink-safe binary/info reads reject symlinks and succeed on regular files.
    const binOk = await env.readBinaryFile('/workspace/src/hello.ts', BACKGROUND_CONTEXT)
    expect(binOk.ok).toBe(true)
    const readerOk = await env.openBinaryReader('/workspace/src/hello.ts', {}, BACKGROUND_CONTEXT)
    expect(readerOk.ok).toBe(true)
    if (readerOk.ok) await readerOk.value.close(BACKGROUND_CONTEXT)
    const infoOk = await env.fileInfo('/workspace/src/hello.ts', BACKGROUND_CONTEXT)
    expect(infoOk.ok && infoOk.value.kind).toBe('file')
    const infoLink = await env.fileInfo('/workspace/escape-link.txt', BACKGROUND_CONTEXT)
    expect(infoLink.ok).toBe(false)
    if (!infoLink.ok) expect(infoLink.error.code).toBe('permission_denied')
    const missingReader = await env.openBinaryReader(
      '/workspace/does-not-exist.txt',
      {},
      BACKGROUND_CONTEXT
    )
    expect(missingReader.ok).toBe(false)
    if (!missingReader.ok) expect(missingReader.error.code).toBe('not_found')

    // Streaming text line reader honors maxLines, CRLF/LF, >64 KiB multi-byte UTF-8 boundaries, and early close.
    const longLine = `${'a'.repeat(65_534)}🚀xinn chào`
    const bigContent = `\uFEFFfirst\r\nsecond\n${longLine}\nfourth`
    fs.writeFileSync(path.join(workspace, 'big.txt'), bigContent, 'utf8')
    const head2 = await env.readTextLines('/workspace/big.txt', { maxLines: 2 }, BACKGROUND_CONTEXT)
    expect(head2.ok && head2.value).toEqual(['first', 'second'])

    const allLines = await env.readTextLines('/workspace/big.txt', undefined, BACKGROUND_CONTEXT)
    expect(allLines.ok && allLines.value).toEqual(['first', 'second', longLine, 'fourth'])

    const lineReader = await env.openTextLineReader('/workspace/big.txt', BACKGROUND_CONTEXT)
    expect(lineReader.ok).toBe(true)
    if (lineReader.ok) {
      const first = await lineReader.value.readLine(BACKGROUND_CONTEXT)
      expect(first.ok && first.value).toEqual({ text: 'first', terminated: true })
      await lineReader.value.close(BACKGROUND_CONTEXT)
      const afterClose = await lineReader.value.readLine(BACKGROUND_CONTEXT)
      expect(afterClose.ok && afterClose.value).toBeUndefined()
    }
  })

  it('execs inside Gondolin VM with /workspace cwd, strips host env, streams output, handles abort, and fails closed on VM error', async () => {
    const { workspace } = makeTempWorkspace()
    const calls: Array<{ cmd: string | string[]; cwd: string; env?: Record<string, string> }> = []
    const fakeVm: GondolinVmLike = {
      backend: 'gondolin-krun',
      exec(cmd, opts) {
        calls.push({ cmd, cwd: opts.cwd, env: opts.env })
        const chunks: GondolinExecOutputChunk[] = [
          { stream: 'stdout', data: Buffer.from('hello ') },
          { stream: 'stderr', data: Buffer.from('warn\n') },
        ]
        const promise = new Promise<{ exitCode: number }>((resolve, reject) => {
          if (opts.signal?.aborted) {
            reject(new Error('aborted'))
            return
          }
          resolve({ exitCode: 0 })
        })
        return Object.assign(promise, {
          async *output() {
            for (const c of chunks) yield c
          },
        })
      },
      close: async () => undefined,
    }

    const inner = new NodeExecutionEnv({ cwd: workspace })
    const env = createGondolinExecutionEnv(inner, {
      conversationId: 7,
      workspacePath: workspace,
      isReadOnlyWorkspace: () => false,
      getVm: async () => fakeVm,
    })

    const received: Array<{ stream: string; text: string }> = []
    const res = await env.exec(
      'echo hi',
      {
        cwd: path.join(workspace, 'src'),
        env: {
          TERM: 'xterm-256color',
          HOME: '/Users/admin',
          PATH: '/opt/homebrew/bin',
          SSH_AUTH_SOCK: '/tmp/ssh.sock',
          COCA_MASTER_KEY: '00'.repeat(32),
        },
        onOutput: (text, _ctx, info) => received.push({ stream: info.stream, text }),
      },
      BACKGROUND_CONTEXT
    )
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.value.exitCode).toBe(0)
      expect(res.value.spillPath).toBeUndefined()
    }
    expect(calls[0]?.cwd).toBe('/workspace/src')
    expect(calls[0]?.env).toEqual({ TERM: 'xterm-256color' })
    expect(received).toEqual([
      { stream: 'stdout', text: 'hello ' },
      { stream: 'stderr', text: 'warn\n' },
    ])

    // Aborted context returns ExecutionError('aborted').
    const { context: abortedCtx, cancel } = withCancel(BACKGROUND_CONTEXT)
    cancel()
    const aborted = await env.exec('echo never', undefined, abortedCtx)
    expect(aborted.ok).toBe(false)
    if (!aborted.ok) expect(aborted.error.code).toBe('aborted')

    // VM boot failure fails closed with spawn_error (zero local fallback).
    const brokenEnv = createGondolinExecutionEnv(inner, {
      conversationId: 8,
      workspacePath: workspace,
      isReadOnlyWorkspace: () => false,
      getVm: async () => {
        throw new Error('krun unavailable')
      },
    })
    const failed = await brokenEnv.exec(
      'echo should-not-run-locally',
      undefined,
      BACKGROUND_CONTEXT
    )
    expect(failed.ok).toBe(false)
    if (!failed.ok) {
      expect(failed.error.code).toBe('spawn_error')
      expect(failed.error.message).toContain('krun unavailable')
    }
  })
})
