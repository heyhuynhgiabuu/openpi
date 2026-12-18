/**
 * Per-command read-only allowlists and flag validators for Orchestrator `plan` mode.
 * Split from `orchestratorBashGuard.ts` to keep both modules compact and under 300 LOC.
 */

export interface CommandToken {
  value: string
  hasUnquotedGlob: boolean
  canExpandToFlag: boolean
}

const SYSTEM_BIN_PREFIXES = ['/bin/', '/usr/bin/', '/usr/local/bin/', '/opt/homebrew/bin/'] as const

const SIMPLE_READONLY_CMDS = new Set([
  'grep',
  'egrep',
  'fgrep',
  'ls',
  'cat',
  'head',
  'wc',
  'pwd',
  'which',
  'stat',
  'readlink',
  'realpath',
  'dirname',
  'basename',
  'cut',
  'tr',
  'diff',
  'echo',
  'true',
  'false',
  'test',
  '[',
])

const FIND_MUTATING_FLAGS = new Set([
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
  '-delete',
  '-fprint',
  '-fprint0',
  '-fprintf',
  '-fls',
])

const GIT_READONLY_SUBCOMMANDS = new Set([
  'status',
  'diff',
  'log',
  'show',
  'rev-parse',
  'blame',
  'ls-files',
  'ls-tree',
  'cat-file',
  'describe',
  'shortlog',
  'merge-base',
  'name-rev',
])

const GIT_BRANCH_FLAGS = new Set([
  '--list',
  '-a',
  '--all',
  '-r',
  '--remotes',
  '-v',
  '-vv',
  '--verbose',
  '--show-current',
  '--no-color',
  '--color',
  '--merged',
  '--no-merged',
  '--contains',
  '--points-at',
  '--sort',
  '--format',
])

const GIT_TAG_FLAGS = new Set([
  '-l',
  '--list',
  '-n',
  '--sort',
  '--contains',
  '--points-at',
  '--merged',
  '--no-merged',
  '--format',
])

const GIT_VALUE_FLAGS = new Set(['--contains', '--points-at', '--sort', '--format'])
const UNIQ_VALUE_LONG_FLAGS = new Set(['--skip-fields', '--skip-chars', '--check-chars'])

function hasShortFlagChar(arg: string, pattern: RegExp): boolean {
  return (
    arg.startsWith('-') && !arg.startsWith('--') && arg.length > 1 && pattern.test(arg.slice(1))
  )
}

export function resolveAllowedCmdName(rawCmd: string): string | null {
  if (!rawCmd.includes('/')) return rawCmd
  for (const prefix of SYSTEM_BIN_PREFIXES) {
    if (rawCmd.startsWith(prefix)) {
      const name = rawCmd.slice(prefix.length)
      return name.length > 0 && !name.includes('/') ? name : null
    }
  }
  return null
}

function isReadOnlyUniq(argTokens: readonly CommandToken[]): boolean {
  if (argTokens.some((t) => t.hasUnquotedGlob)) return false
  let positionals = 0
  let afterDoubleDash = false
  for (let i = 0; i < argTokens.length; i += 1) {
    const arg = argTokens[i]?.value
    if (arg === undefined) break
    if (positionals > 0) return false
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true
      continue
    }
    if (!afterDoubleDash && arg.startsWith('-') && arg !== '-') {
      if (arg.startsWith('--')) {
        if (!arg.includes('=') && UNIQ_VALUE_LONG_FLAGS.has(arg)) i += 1
        continue
      }
      if (/^[fsw]$/.test(arg.slice(1))) i += 1
      continue
    }
    positionals += 1
  }
  return true
}

function isReadOnlyGitRefList(
  rest: readonly CommandToken[],
  allowed: ReadonlySet<string>
): boolean {
  if (rest.length === 0) return true
  if (rest.some((t) => t.hasUnquotedGlob)) return false
  let hasListFlag = false
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]?.value
    if (arg === undefined) break
    const eqIdx = arg.indexOf('=')
    const flagName = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg
    if (allowed.has(flagName)) {
      if (flagName === '-l' || flagName === '--list') hasListFlag = true
      if (eqIdx < 0 && GIT_VALUE_FLAGS.has(flagName)) i += 1
      continue
    }
    if (arg.startsWith('-')) return false
    if (!hasListFlag) return false
  }
  return true
}

function isDisallowedGitArg(arg: string): boolean {
  return (
    arg.startsWith('--out') ||
    arg.startsWith('--ext') ||
    arg.startsWith('--textc') ||
    arg.startsWith('--fil') ||
    arg.startsWith('--show-sig') ||
    arg.startsWith('--pag') ||
    arg.includes('%G')
  )
}

export function findReadOnlyGitSubcommand(
  args: readonly string[]
): { sub: string; subIndex: number } | null {
  let idx = 0
  while (idx < args.length) {
    const tok = args[idx]
    if (!tok) return null
    if (tok === '--no-pager' || tok === '-P' || tok === '--bare') {
      idx += 1
      continue
    }
    if (tok.startsWith('-')) return null
    break
  }
  const sub = args[idx]
  return sub ? { sub, subIndex: idx } : null
}

export function gitHardeningArgsForSubcommand(sub: string): readonly string[] {
  if (sub === 'diff' || sub === 'show' || sub === 'log') {
    return ['--no-ext-diff', '--no-textconv']
  }
  if (sub === 'blame') return ['--no-textconv']
  return []
}

function isReadOnlyGit(argTokens: readonly CommandToken[]): boolean {
  const args = argTokens.map((t) => t.value)
  const found = findReadOnlyGitSubcommand(args)
  if (!found) return false
  const restTokens = argTokens.slice(found.subIndex + 1)
  const rest = args.slice(found.subIndex + 1)
  if (GIT_READONLY_SUBCOMMANDS.has(found.sub)) {
    if (
      found.sub === 'status' &&
      rest.some((arg) => arg.startsWith('--v') || hasShortFlagChar(arg, /v/))
    ) {
      return false
    }
    if (
      found.sub === 'cat-file' &&
      rest.some((arg) => arg.startsWith('--t') || arg.startsWith('--fi'))
    ) {
      return false
    }
    return !rest.some(isDisallowedGitArg)
  }
  if (found.sub === 'branch') return isReadOnlyGitRefList(restTokens, GIT_BRANCH_FLAGS)
  if (found.sub === 'tag') return isReadOnlyGitRefList(restTokens, GIT_TAG_FLAGS)
  return false
}

export function isReadOnlyCommandTokens(tokens: readonly CommandToken[]): boolean {
  const first = tokens[0]
  if (!first || first.hasUnquotedGlob) return false
  const cmd = resolveAllowedCmdName(first.value)
  if (!cmd) return false
  const argTokens = tokens.slice(1)
  if (SIMPLE_READONLY_CMDS.has(cmd)) return true
  if (argTokens.some((t) => t.canExpandToFlag)) return false
  const args = argTokens.map((t) => t.value)
  if (cmd === 'rg') {
    return !args.some(
      (a) =>
        a === '--pre' || a.startsWith('--pre=') || a === '--pre-glob' || a.startsWith('--pre-glob=')
    )
  }
  if (cmd === 'fd' || cmd === 'fdfind') {
    return !args.some(
      (a) =>
        a === '--exec' ||
        a.startsWith('--exec=') ||
        a === '--exec-batch' ||
        a.startsWith('--exec-batch=') ||
        hasShortFlagChar(a, /[xX]/)
    )
  }
  if (cmd === 'tree') {
    return !args.some(
      (a) => a === '--output' || a.startsWith('--output=') || hasShortFlagChar(a, /o/)
    )
  }
  if (cmd === 'printf') {
    for (const arg of args) {
      if (arg === '--') break
      if (arg.startsWith('-')) return false
    }
    return true
  }
  if (cmd === 'sort') {
    return !args.some(
      (a) => a.startsWith('--o') || a.startsWith('--co') || hasShortFlagChar(a, /o/)
    )
  }
  if (cmd === 'uniq') return isReadOnlyUniq(argTokens)
  if (cmd === 'tail') {
    return !args.some((a) => a.startsWith('--f') || hasShortFlagChar(a, /[fF]/))
  }
  if (cmd === 'find') return !args.some((a) => FIND_MUTATING_FLAGS.has(a))
  if (cmd === 'git') return isReadOnlyGit(argTokens)
  return false
}
