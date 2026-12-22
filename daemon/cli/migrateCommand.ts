import path from 'node:path'
import { takeFlagValue } from '../cliFlags'
import { migrateDataDir } from '../migrateCore'
import { resolveServiceDataDir } from './serviceDataDir'

export interface MigrateCliOptions {
  readonly version: string
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly homeDir?: string
  readonly stdout?: (line: string) => void
  readonly stderr?: (line: string) => void
}

const MIGRATE_USAGE = 'Usage: coca migrate --from <dir> [--to <dir>] [--dry-run] [--json]'

export async function runMigrateCommand(
  argv: readonly string[],
  options: MigrateCliOptions
): Promise<number> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const writeOut = options.stdout ?? ((line: string) => console.log(line))
  const writeErr = options.stderr ?? ((line: string) => console.error(line))

  let fromArg: string | undefined
  let toArg: string | undefined
  let dryRun = false
  let json = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--from') {
      fromArg = takeFlagValue(argv, i, arg)
      i += 1
    } else if (arg === '--to') {
      toArg = takeFlagValue(argv, i, arg)
      i += 1
    } else if (arg === '--dry-run') {
      dryRun = true
    } else if (arg === '--json') {
      json = true
    } else {
      writeErr(`Unknown option for 'coca migrate': ${arg}`)
      writeErr(MIGRATE_USAGE)
      return 2
    }
  }
  if (!fromArg) {
    writeErr(MIGRATE_USAGE)
    return 2
  }
  const effectiveEnv = options.homeDir ? { ...env, HOME: options.homeDir } : env
  const toDir = toArg ? path.resolve(toArg) : resolveServiceDataDir(effectiveEnv, platform)
  const result = await migrateDataDir({
    fromDir: path.resolve(fromArg),
    toDir,
    dryRun,
    env: effectiveEnv,
    platform,
    homeDir: options.homeDir,
    version: options.version,
  })
  if (json) {
    writeOut(JSON.stringify(result))
    return 0
  }
  writeOut(
    result.dryRun
      ? `Dry run: would migrate ${result.fromDir} -> ${result.toDir} (${result.files.length} files)`
      : `Migrated ${result.fromDir} -> ${result.toDir} (${result.files.length} files; source untouched)`
  )
  writeOut(`Files: ${result.files.join(', ')}`)
  if (result.keyFileRewritten && result.rewrittenKeyFile) {
    writeOut(`Rewrote daemon.json keyFile -> ${result.rewrittenKeyFile}`)
  }
  for (const warning of result.warnings) {
    writeErr(`Warning: ${warning}`)
  }
  if (!result.dryRun) {
    writeOut('')
    writeOut('Next steps:')
    writeOut(`  coca doctor --data-dir ${JSON.stringify(result.toDir)}`)
    writeOut('  coca service uninstall --legacy')
    writeOut(`  coca service install --data-dir ${JSON.stringify(result.toDir)}`)
  }
  return 0
}
