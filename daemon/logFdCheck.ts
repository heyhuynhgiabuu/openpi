import { execFileSync } from 'node:child_process'
import fs from 'node:fs'

const LINUX_FDINFO_FLAGS_RE = /^flags:\s*([0-7]+)\s*$/m
const LSOF_FD_RE = /^f(\d+)$/
const LSOF_FLAGS_RE = /^G0x([0-9a-fA-F]+)(?:;|$)/

export function parseLinuxFdInfoFlags(content: string): number | null {
  const match = LINUX_FDINFO_FLAGS_RE.exec(content)
  if (!match?.[1]) return null
  const parsed = Number.parseInt(match[1], 8)
  return Number.isSafeInteger(parsed) ? parsed : null
}

export function parseLsofFdFlags(stdout: string): Map<number, number> {
  const result = new Map<number, number>()
  let currentFd: number | null = null
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith('f')) {
      const fdMatch = LSOF_FD_RE.exec(line)
      currentFd = fdMatch?.[1] ? Number.parseInt(fdMatch[1], 10) : null
      continue
    }
    if (currentFd === null) continue
    const flagMatch = LSOF_FLAGS_RE.exec(line)
    if (flagMatch?.[1]) {
      const parsed = Number.parseInt(flagMatch[1], 16)
      if (Number.isSafeInteger(parsed)) result.set(currentFd, parsed)
      currentFd = null
    }
  }
  return result
}

function areFdsAppendSafe(fds: readonly number[], platform: NodeJS.Platform): boolean {
  const oAppend = fs.constants.O_APPEND
  if (fds.length === 0 || !oAppend) return false
  if (platform === 'linux') {
    for (const fd of fds) {
      try {
        const content = fs.readFileSync(`/proc/self/fdinfo/${fd}`, 'utf8')
        const flags = parseLinuxFdInfoFlags(content)
        if (flags === null || (flags & oAppend) === 0) return false
      } catch {
        return false
      }
    }
    return true
  }
  if (platform === 'darwin') {
    try {
      // Absolute path required: launchd's minimal PATH omits /usr/sbin.
      const out = execFileSync(
        '/usr/sbin/lsof',
        ['-nP', '-p', String(process.pid), '-a', '-d', fds.join(','), '-F', 'fG'],
        { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }
      )
      const flagMap = parseLsofFdFlags(out)
      for (const fd of fds) {
        const flags = flagMap.get(fd)
        if (flags === undefined || (flags & oAppend) === 0) return false
      }
      return true
    } catch {
      return false
    }
  }
  return false
}

export function isStdioAttachedToLogFile(
  logPath: string,
  fds: readonly number[] = [1, 2],
  platform: NodeJS.Platform = process.platform
): boolean {
  if (platform !== 'darwin' && platform !== 'linux') return false
  let logStat: fs.BigIntStats
  try {
    logStat = fs.lstatSync(logPath, { bigint: true })
  } catch {
    return false
  }
  if (logStat.isSymbolicLink() || !logStat.isFile()) return false
  const matchedFds: number[] = []
  for (const fd of fds) {
    try {
      const fdStat = fs.fstatSync(fd, { bigint: true })
      if (fdStat.isFile() && fdStat.dev === logStat.dev && fdStat.ino === logStat.ino) {
        matchedFds.push(fd)
      }
    } catch {
      // Closed or inaccessible fd.
    }
  }
  if (matchedFds.length === 0) return false
  return areFdsAppendSafe(matchedFds, platform)
}
