/** Shared flag helpers for offline `daemon/` CLI subcommands. */
export function takeFlagValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1]
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`)
  }
  return value
}

export function readDataDirFlag(argv: readonly string[]): { dataDir?: string; rest: string[] } {
  let dataDir: string | undefined
  const rest: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--data-dir') {
      dataDir = takeFlagValue(argv, i, arg)
      i += 1
    } else {
      rest.push(arg)
    }
  }
  return { dataDir, rest }
}

export function readDataDirAndJsonFlags(argv: readonly string[]): {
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
      dataDir = takeFlagValue(argv, i, arg)
      i += 1
    } else if (arg === '--json') {
      json = true
    } else {
      rest.push(arg)
    }
  }
  return { dataDir, json, rest }
}

export function hasControlChars(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}
