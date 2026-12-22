import fsPromises from 'node:fs/promises'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import type { ControlMetrics } from './controlProtocol'

export interface CollectDaemonMetricsOptions {
  readonly dataDir: string
  readonly getSseClients: () => number
  readonly getPtySessions: () => number
  readonly uptimeSec?: number
  readonly memoryUsage?: NodeJS.MemoryUsage
  readonly eventLoopUtilization?: () => { active: number; idle: number; utilization: number }
}

function clampNonNegative(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0
}

function clampNonNegativeInt(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0
}

function clampUnit(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
}

export async function safeRegularFileSize(filePath: string): Promise<number | null> {
  try {
    const stat = await fsPromises.lstat(filePath)
    if (stat.isSymbolicLink() || !stat.isFile()) return null
    return clampNonNegativeInt(stat.size)
  } catch {
    return null
  }
}

/**
 * Collects stateless runtime metrics without timers or background wakeups.
 * Uses lifetime `performance.eventLoopUtilization()` so callers can diff two snapshots.
 */
export async function collectDaemonMetrics(
  options: CollectDaemonMetricsOptions
): Promise<ControlMetrics> {
  const readElu = options.eventLoopUtilization ?? (() => performance.eventLoopUtilization())
  const elu = readElu()
  const mem = options.memoryUsage ?? process.memoryUsage()
  const [sqliteBytes, sqliteWalBytes, logBytes] = await Promise.all([
    safeRegularFileSize(path.join(options.dataDir, 'openpi.sqlite')),
    safeRegularFileSize(path.join(options.dataDir, 'openpi.sqlite-wal')),
    safeRegularFileSize(path.join(options.dataDir, 'daemon.log')),
  ])
  return {
    uptimeSec: clampNonNegative(options.uptimeSec ?? process.uptime()),
    rssBytes: clampNonNegativeInt(mem.rss),
    heapUsedBytes: clampNonNegativeInt(mem.heapUsed),
    heapTotalBytes: clampNonNegativeInt(mem.heapTotal),
    externalBytes: clampNonNegativeInt(mem.external),
    eventLoopUtilization: clampUnit(elu.utilization),
    eventLoopActiveMs: clampNonNegative(elu.active),
    eventLoopIdleMs: clampNonNegative(elu.idle),
    sseClients: clampNonNegativeInt(options.getSseClients()),
    ptySessions: clampNonNegativeInt(options.getPtySessions()),
    sqliteBytes,
    sqliteWalBytes: sqliteWalBytes ?? 0,
    logBytes,
  }
}
