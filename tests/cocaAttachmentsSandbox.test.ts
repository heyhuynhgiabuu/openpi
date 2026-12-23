import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { evaluateHardPolicy } from '../server/pi/durable/policyEvaluation'
import {
  buildMacosSeatbeltProfile,
  ensureSandboxTmpDir,
  MACOS_SANDBOX_EXEC_PATH,
} from '../server/services/macosSandbox'
import {
  clearHardProtectedRoots,
  registerHardProtectedRoots,
} from '../server/services/protectedPaths'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  clearHardProtectedRoots()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('per-conversation attachment sandbox and policy carve-out', () => {
  it.skipIf(process.platform !== 'darwin')(
    'allows read on conv-1 while denying write, conv-2, and openpi.sqlite',
    () => {
      const base = makeTempDir('coca-att-sbx-')
      const dataDir = path.join(base, 'data')
      const ws = path.join(base, 'ws')
      const conv1 = path.join(dataDir, 'attachments', 'conv-1')
      const conv2 = path.join(dataDir, 'attachments', 'conv-2')
      fs.mkdirSync(ws, { recursive: true })
      fs.mkdirSync(conv1, { recursive: true })
      fs.mkdirSync(conv2, { recursive: true })
      const f1 = path.join(conv1, 'aaaaaaaaaaaaaaaa-note.txt')
      const f2 = path.join(conv2, 'bbbbbbbbbbbbbbbb-other.txt')
      const sqlite = path.join(dataDir, 'openpi.sqlite')
      fs.writeFileSync(f1, 'CONV1_OK')
      fs.writeFileSync(f2, 'CONV2_SECRET')
      fs.writeFileSync(sqlite, 'DB_SECRET')
      registerHardProtectedRoots([dataDir])

      const baseOpts = { workspacePath: ws, allowedReadRoots: [conv1] }
      expect(
        evaluateHardPolicy(
          { type: 'toolCall', id: '1', name: 'read', arguments: { path: f1 } },
          baseOpts
        )
      ).toBeUndefined()
      expect(
        evaluateHardPolicy(
          { type: 'toolCall', id: '2', name: 'write', arguments: { path: f1, content: 'x' } },
          baseOpts
        )
      ).toHaveProperty('block')
      expect(
        evaluateHardPolicy(
          { type: 'toolCall', id: '3', name: 'read', arguments: { path: f2 } },
          baseOpts
        )
      ).toHaveProperty('block')
      expect(
        evaluateHardPolicy(
          { type: 'toolCall', id: '4', name: 'read', arguments: { path: sqlite } },
          baseOpts
        )
      ).toHaveProperty('block')

      const tmp = ensureSandboxTmpDir(ws, base)
      const profile = buildMacosSeatbeltProfile({
        workspacePath: ws,
        sandboxTmpDir: tmp,
        homeDir: base,
        hardProtectedRoots: [dataDir],
        extraReadOnlyDirs: [conv1],
      })
      const run = (cmd: string) =>
        spawnSync(MACOS_SANDBOX_EXEC_PATH, ['-p', profile, '--', '/bin/sh', '-c', cmd], {
          encoding: 'utf8',
        })
      expect(run(`cat "${f1}"`).stdout).toBe('CONV1_OK')
      expect(run(`echo nope > "${f1}"`).status).not.toBe(0)
      expect(run(`cat "${f2}"`).status).not.toBe(0)
      expect(run(`cat "${sqlite}"`).status).not.toBe(0)
      execFileSync(MACOS_SANDBOX_EXEC_PATH, [
        '-p',
        profile,
        '--',
        '/bin/sh',
        '-c',
        `echo ok > "${path.join(ws, 'ok')}"`,
      ])
      expect(fs.readFileSync(path.join(ws, 'ok'), 'utf8').trim()).toBe('ok')
    }
  )
})
