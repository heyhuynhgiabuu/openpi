import type { ControlStatusResult } from '../controlProtocol'

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const days = Math.floor(total / 86_400)
  const hours = Math.floor((total % 86_400) / 3_600)
  const mins = Math.floor((total % 3_600) / 60)
  const secs = total % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${mins}m`
  if (mins > 0) return `${mins}m ${secs}s`
  return `${secs}s`
}

export function formatControlStatus(parsed: ControlStatusResult): string {
  const lines = [
    `State:       ${parsed.state}`,
    `PID:         ${parsed.pid}`,
    `Version:     ${parsed.version}`,
    `Endpoint:    ${parsed.endpoint}`,
    ...(parsed.localEndpoint ? [`Local:       ${parsed.localEndpoint}`] : []),
    ...(parsed.localSocketPath ? [`Local sock:  ${parsed.localSocketPath}`] : []),
    `UI:          ${parsed.ui}`,
    `Control:     ${parsed.controlEnabled ? 'enabled' : 'disabled'}`,
    `Cipher:      ${parsed.cipherSource}`,
    `Workspaces:  ${parsed.workspaceCount}`,
    `Devices:     ${parsed.activeDeviceCount} active`,
    `Data dir:    ${parsed.dataDir}`,
    `Started at:  ${parsed.startedAt}`,
  ]
  if (parsed.metrics) {
    const m = parsed.metrics
    const sqlite = m.sqliteBytes === null ? 'absent' : formatBytes(m.sqliteBytes)
    const log = m.logBytes === null ? 'absent' : formatBytes(m.logBytes)
    const eluPct = (m.eventLoopUtilization * 100).toFixed(1)
    lines.push(
      `Uptime:      ${formatDuration(m.uptimeSec)}`,
      `Memory:      ${formatBytes(m.rssBytes)} RSS (${formatBytes(m.heapUsedBytes)} / ${formatBytes(m.heapTotalBytes)} heap)`,
      `Event loop:  ${eluPct}% (lifetime)`,
      `Connections: ${m.sseClients} SSE, ${m.ptySessions} PTY`,
      `Storage:     SQLite ${sqlite}, WAL ${formatBytes(m.sqliteWalBytes)}, Log ${log}`
    )
  }
  return lines.join('\n')
}
