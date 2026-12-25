import fs from 'node:fs'
import path from 'node:path'
import { hasControlChars } from '../cliFlags'

export const LAUNCHD_LABEL = 'com.coca.daemon'
export const SYSTEMD_UNIT = 'coca-daemon.service'
const DEFAULT_SERVICE_PATH = '/usr/local/bin:/usr/bin:/bin'

export type ServicePlatform = 'darwin' | 'linux'

export interface ServiceSpec {
  readonly repoRoot: string
  readonly dataDir: string
  readonly nodePath: string
  readonly pathEnv: string
}

export function serviceFilePath(platform: NodeJS.Platform, homeDir: string): string | null {
  if (platform === 'darwin') {
    return path.posix.join(homeDir, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`)
  }
  if (platform === 'linux') {
    return path.posix.join(homeDir, '.config', 'systemd', 'user', SYSTEMD_UNIT)
  }
  return null
}

export function serviceLogPath(dataDir: string): string {
  return path.join(dataDir, 'daemon.log')
}

export function sanitizeServicePathEnv(raw?: string, nodePath?: string): string {
  const entries: string[] = []
  if (nodePath) {
    const nodeDir = path.dirname(nodePath).trim()
    if (nodeDir && !hasControlChars(nodeDir) && nodeDir.startsWith('/')) {
      entries.push(nodeDir)
    }
  }
  if (raw) {
    for (const part of raw.split(':')) {
      const trimmed = part.trim()
      if (!trimmed || hasControlChars(trimmed) || !trimmed.startsWith('/')) continue
      if (!entries.includes(trimmed)) entries.push(trimmed)
    }
  }
  return entries.length > 0 ? entries.join(':') : DEFAULT_SERVICE_PATH
}

export function assertSafeServiceSpec(spec: ServiceSpec): ServiceSpec {
  for (const [label, value] of [
    ['repoRoot', spec.repoRoot],
    ['dataDir', spec.dataDir],
    ['nodePath', spec.nodePath],
  ] as const) {
    if (!value || hasControlChars(value)) {
      throw new Error(`Invalid value or control character in service ${label}`)
    }
  }
  return {
    repoRoot: path.resolve(spec.repoRoot),
    dataDir: path.resolve(spec.dataDir),
    nodePath: spec.nodePath,
    pathEnv: sanitizeServicePathEnv(spec.pathEnv, spec.nodePath),
  }
}

const escapeXml = (v: string) =>
  v
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')

const unescapeXml = (v: string) =>
  v
    .replaceAll('&apos;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&')

const escapeSystemdPercent = (v: string) => v.replaceAll('%', '%%')
const quoteSystemd = (v: string) =>
  `"${escapeSystemdPercent(v).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
// systemd expands ${VAR}/$VAR inside ExecStart= even when double-quoted; double $ to keep literals.
const quoteSystemdExecArg = (v: string) =>
  `"${escapeSystemdPercent(v)
    .replaceAll('$', () => '$$')
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')}"`

function unquoteSystemdExecArg(raw: string): string {
  let value = raw.trim()
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    value = value.slice(1, -1).replace(/\\(["\\])/g, '$1')
  }
  return value.replaceAll('$$', '$').replaceAll('%%', '%')
}

export function renderLaunchdPlist(rawSpec: ServiceSpec): string {
  const spec = assertSafeServiceSpec(rawSpec)
  const cliEntry = path.join(spec.repoRoot, 'out', 'cli', 'index.js')
  const logPath = serviceLogPath(spec.dataDir)
  // Unit passes only --data-dir; runtime config lives in 0600 daemon.json and PATH is the sole env var.
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '\t<key>Label</key>',
    `\t<string>${escapeXml(LAUNCHD_LABEL)}</string>`,
    '\t<key>ProgramArguments</key>',
    '\t<array>',
    `\t\t<string>${escapeXml(spec.nodePath)}</string>`,
    `\t\t<string>${escapeXml(cliEntry)}</string>`,
    '\t\t<string>daemon</string>',
    '\t\t<string>--data-dir</string>',
    `\t\t<string>${escapeXml(spec.dataDir)}</string>`,
    '\t</array>',
    '\t<key>WorkingDirectory</key>',
    `\t<string>${escapeXml(spec.repoRoot)}</string>`,
    '\t<key>RunAtLoad</key>',
    '\t<true/>',
    '\t<key>KeepAlive</key>',
    '\t<dict>',
    '\t\t<key>SuccessfulExit</key>',
    '\t\t<false/>',
    '\t</dict>',
    '\t<key>AbandonProcessGroup</key>',
    '\t<true/>',
    '\t<key>Umask</key>',
    '\t<integer>63</integer>',
    '\t<key>EnvironmentVariables</key>',
    '\t<dict>',
    '\t\t<key>PATH</key>',
    `\t\t<string>${escapeXml(spec.pathEnv)}</string>`,
    '\t</dict>',
    '\t<key>StandardOutPath</key>',
    `\t<string>${escapeXml(logPath)}</string>`,
    '\t<key>StandardErrorPath</key>',
    `\t<string>${escapeXml(logPath)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n')
}

export function renderSystemdUnit(rawSpec: ServiceSpec): string {
  const spec = assertSafeServiceSpec(rawSpec)
  const cliEntry = path.join(spec.repoRoot, 'out', 'cli', 'index.js')
  const logPath = serviceLogPath(spec.dataDir)
  // systemd treats quotes in WorkingDirectory= literally; escape only % specifiers.
  return [
    '[Unit]',
    'Description=Coca headless daemon',
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    'KillMode=process',
    `WorkingDirectory=${escapeSystemdPercent(spec.repoRoot)}`,
    `ExecStart=${quoteSystemdExecArg(spec.nodePath)} ${quoteSystemdExecArg(cliEntry)} daemon --data-dir ${quoteSystemdExecArg(spec.dataDir)}`,
    'Restart=on-failure',
    'RestartSec=5',
    'UMask=0077',
    `Environment=${quoteSystemd(`PATH=${spec.pathEnv}`)}`,
    `StandardOutput=${escapeSystemdPercent(`append:${logPath}`)}`,
    `StandardError=${escapeSystemdPercent(`append:${logPath}`)}`,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n')
}

function readSystemdServiceField(content: string, key: string): string | null {
  let inService = false
  const prefix = `${key}=`
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.startsWith('[') && line.endsWith(']')) {
      inService = line === '[Service]'
      continue
    }
    if (!inService || !line.startsWith(prefix)) continue
    return line.slice(prefix.length).trim() || null
  }
  return null
}

export function parseServiceWorkingDir(platform: ServicePlatform, content: string): string | null {
  if (platform === 'darwin') {
    const match = /<key>WorkingDirectory<\/key>\s*<string>([\s\S]*?)<\/string>/.exec(content)
    return match?.[1] ? unescapeXml(match[1].trim()) : null
  }
  const raw = readSystemdServiceField(content, 'WorkingDirectory')
  return raw ? raw.replaceAll('%%', '%') : null
}

export function parseServiceDataDir(platform: ServicePlatform, content: string): string | null {
  if (platform === 'darwin') {
    const match = /<string>--data-dir<\/string>\s*<string>([\s\S]*?)<\/string>/.exec(content)
    return match?.[1] ? unescapeXml(match[1].trim()) : null
  }
  const execStart = readSystemdServiceField(content, 'ExecStart')
  if (!execStart) return null
  const match = /--data-dir\s+("(?:\\.|[^"\\])*"|\S+)/.exec(execStart)
  return match?.[1] ? unquoteSystemdExecArg(match[1]) : null
}

export function canonicalizePath(target: string): string {
  const resolved = path.resolve(target)
  try {
    return fs.realpathSync.native(resolved)
  } catch {
    return resolved
  }
}

export function serviceMatchesRepo(
  platform: ServicePlatform,
  content: string,
  repoRoot: string
): boolean {
  const workingDir = parseServiceWorkingDir(platform, content)
  return workingDir !== null && canonicalizePath(workingDir) === canonicalizePath(repoRoot)
}
