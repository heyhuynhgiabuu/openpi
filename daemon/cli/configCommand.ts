import {
  applyDaemonConfigSet,
  isDaemonConfigKey,
  readDaemonConfig,
  writeDaemonConfig,
} from '../daemonConfig'
import { withDataDirOverride } from '../envVars'
import { resolveHeadlessHostConfig } from '../hostConfig'

export interface ConfigCommandOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly stdout?: (line: string) => void
}

function readDataDirAndFlags(argv: readonly string[]): {
  dataDir?: string
  json: boolean
  rest: string[]
} {
  let dataDir: string | undefined
  let json = false
  const rest: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--data-dir') {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) {
        throw new Error('Missing value for --data-dir')
      }
      dataDir = next
      i += 1
    } else if (arg === '--json') {
      json = true
    } else {
      rest.push(arg)
    }
  }
  return { dataDir, json, rest }
}

export function runConfigCommand(
  subcommand: string | undefined,
  argv: readonly string[],
  options: ConfigCommandOptions = {}
): void {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const writeOut = options.stdout ?? ((line: string) => console.log(line))
  const { dataDir, json, rest } = readDataDirAndFlags(argv)
  const effectiveEnv = dataDir ? withDataDirOverride(env, dataDir) : env
  const hostConfig = resolveHeadlessHostConfig({ env: effectiveEnv, platform })

  if (subcommand === 'show') {
    if (rest.length > 0) throw new Error('Usage: coca config show [--data-dir <path>] [--json]')
    const config = readDaemonConfig(hostConfig.dataDir, { platform }) ?? {}
    if (json) {
      writeOut(JSON.stringify({ dataDir: hostConfig.dataDir, config }))
      return
    }
    const keys = Object.keys(config)
    if (keys.length === 0) {
      writeOut(`No daemon.json configured in ${hostConfig.dataDir} (using defaults).`)
      return
    }
    writeOut(JSON.stringify(config, null, 2))
    return
  }

  if (subcommand === 'set') {
    if (rest.length !== 2) {
      throw new Error('Usage: coca config set <key> <value> [--data-dir <path>]')
    }
    const [rawKey, rawValue] = rest
    if (!isDaemonConfigKey(rawKey)) {
      throw new Error(`Unknown daemon config key: "${rawKey}"`)
    }
    const existing = readDaemonConfig(hostConfig.dataDir, { platform }) ?? {}
    const updated = applyDaemonConfigSet(existing, rawKey, rawValue)
    const filePath = writeDaemonConfig(hostConfig.dataDir, updated, { platform })
    writeOut(JSON.stringify({ event: 'config_updated', path: filePath, key: rawKey }))
    return
  }

  throw new Error('Usage: coca config <show|set <key> <value>> [--data-dir <path>] [--json]')
}
