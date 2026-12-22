import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { formatControlStatus } from '../daemon/cli/statusFormat'
import { controlStatusResultSchema } from '../daemon/controlProtocol'
import { collectDaemonMetrics } from '../daemon/daemonMetrics'

const dirs: string[] = []

function makeDir(prefix = 'openpi-metrics-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('daemon/daemonMetrics and status formatting', () => {
  it('clamps non-finite/overshoot ELU values, handles missing WAL/log, refuses symlink log, and creates no timers', async () => {
    const dataDir = makeDir()
    const outside = makeDir('openpi-metrics-out-')
    fs.writeFileSync(path.join(dataDir, 'openpi.sqlite'), 'x'.repeat(2048))
    const secretLog = path.join(outside, 'secret.log')
    fs.writeFileSync(secretLog, 'secret')
    fs.symlinkSync(secretLog, path.join(dataDir, 'daemon.log'))

    const resourcesBefore = process
      .getActiveResourcesInfo()
      .filter((kind) => kind === 'Timeout').length
    const metrics = await collectDaemonMetrics({
      dataDir,
      getSseClients: () => 2,
      getPtySessions: () => 1,
      uptimeSec: -5,
      memoryUsage: {
        rss: 100 * 1024 * 1024,
        heapTotal: 40 * 1024 * 1024,
        heapUsed: 20 * 1024 * 1024,
        external: 5 * 1024 * 1024,
        arrayBuffers: 0,
      },
      eventLoopUtilization: () => ({ active: Number.NaN, idle: -1, utilization: 1.0000000002 }),
    })
    const resourcesAfter = process
      .getActiveResourcesInfo()
      .filter((kind) => kind === 'Timeout').length
    expect(resourcesAfter).toBe(resourcesBefore)

    expect(metrics.uptimeSec).toBe(0)
    expect(metrics.eventLoopUtilization).toBe(1)
    expect(metrics.eventLoopActiveMs).toBe(0)
    expect(metrics.eventLoopIdleMs).toBe(0)
    expect(metrics.sqliteBytes).toBe(2048)
    expect(metrics.sqliteWalBytes).toBe(0)
    expect(metrics.logBytes).toBeNull()
    expect(metrics.sseClients).toBe(2)
    expect(metrics.ptySessions).toBe(1)

    const nanMetrics = await collectDaemonMetrics({
      dataDir,
      getSseClients: () => 0,
      getPtySessions: () => 0,
      eventLoopUtilization: () => ({ active: 0, idle: 0, utilization: Number.NaN }),
    })
    expect(nanMetrics.eventLoopUtilization).toBe(0)

    const baseStatus = {
      state: 'running' as const,
      pid: 123,
      version: '0.11.1',
      startedAt: '2026-12-22T00:00:00.000Z',
      dataDir,
      endpoint: 'http://127.0.0.1:8788',
      port: 8788,
      controlSocketPath: path.join(dataDir, 'run', 'ctl.sock'),
      ui: 'renderer' as const,
      controlEnabled: true,
      allowedOrigins: [],
      cipherSource: 'key_file' as const,
      workspaceCount: 1,
      activeDeviceCount: 2,
    }
    const withoutMetrics = controlStatusResultSchema.parse(baseStatus)
    expect(formatControlStatus(withoutMetrics)).not.toContain('Event loop:')

    const withMetrics = controlStatusResultSchema.parse({ ...baseStatus, metrics })
    const formatted = formatControlStatus(withMetrics)
    expect(formatted).toContain('Memory:      100.0 MiB RSS (20.0 MiB / 40.0 MiB heap)')
    expect(formatted).toContain('Event loop:  100.0% (lifetime)')
    expect(formatted).toContain('Connections: 2 SSE, 1 PTY')
    expect(formatted).toContain('Storage:     SQLite 2.0 KiB, WAL 0 B, Log absent')
  })
})
