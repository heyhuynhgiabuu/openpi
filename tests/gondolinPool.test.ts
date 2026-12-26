import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { GondolinVmLike } from '../server/pi/durable/gondolinEnv'
import { createGondolinVmPool } from '../server/pi/durable/gondolinPool'
import { createMultiHarnessEnvController } from '../server/pi/durable/multiHarnessEnv'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Gondolin VM pool active-exec protection and live orchestrator readOnly sync', () => {
  it('does not evict a VM during idle sweep while an exec is active, then evicts once idle after completion', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'coca-gondolin-sweep-'))
    tempDirs.push(ws)
    let fakeNow = 1_000
    let closed = 0
    let finishExec: ((res: { exitCode: number }) => void) | undefined

    const pool = createGondolinVmPool({
      getEgressRules: () => [],
      idleTtlMs: 500,
      sweepIntervalMs: 10,
      now: () => fakeNow,
      createVm: async (): Promise<GondolinVmLike> => ({
        backend: 'gondolin-krun',
        exec: () => {
          const p = new Promise<{ exitCode: number }>((resolve) => {
            finishExec = resolve
          })
          return Object.assign(p, { async *output() {} })
        },
        close: async () => {
          closed += 1
        },
      }),
    })

    try {
      const vm = await pool.acquire(10, ws, () => false)
      const running = vm.exec('long-build', { cwd: '/workspace', stdout: 'pipe', stderr: 'pipe' })

      // Advance well past idleTtlMs while exec is still running -> MUST NOT close.
      fakeNow += 5_000
      await new Promise((r) => setTimeout(r, 35))
      expect(closed).toBe(0)

      // Complete exec -> lastUsedAt refreshes; still alive until idleTtlMs elapses after finish.
      finishExec?.({ exitCode: 0 })
      await running
      expect(closed).toBe(0)

      // Advance past idleTtlMs after exec completed -> sweep closes VM.
      fakeNow += 1_000
      await new Promise((r) => setTimeout(r, 40))
      expect(closed).toBe(1)
    } finally {
      await pool.closeAll()
    }
  })

  it('syncOrchestratorReadOnly immediately flips an already-pooled VM write guard without another tool call', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'coca-gondolin-ro-'))
    tempDirs.push(ws)
    let capturedReadOnly: (() => boolean) | undefined
    const pool = createGondolinVmPool({
      getEgressRules: () => [],
      createVm: async (params): Promise<GondolinVmLike> => {
        capturedReadOnly = params.isReadOnlyWorkspace
        return {
          backend: 'gondolin-krun',
          exec: () => Object.assign(Promise.resolve({ exitCode: 0 }), { async *output() {} }),
          close: async () => undefined,
        }
      },
    })
    const ctrl = createMultiHarnessEnvController({
      defaultCwd: process.cwd(),
      useLocalDaemon: false,
      gondolinPool: pool,
    })

    try {
      await pool.acquire(20, ws, () => false)
      expect(capturedReadOnly?.()).toBe(false)

      // Simulates enter_plan_mode committing OrchestratorDoc.phase = 'plan' mid-session.
      ctrl.syncOrchestratorReadOnly(20, true)
      expect(capturedReadOnly?.()).toBe(true)

      // Simulates exit_plan_mode committing OrchestratorDoc.phase = 'execute'.
      ctrl.syncOrchestratorReadOnly(20, false)
      expect(capturedReadOnly?.()).toBe(false)
    } finally {
      await ctrl.close()
    }
  })
})
