import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { scrubPtyEnv } from './envScrub'

export interface ShellLaunchConfig {
  shell: string
  args: string[]
  env: Record<string, string>
}

const COCA_TERMINAL_ENV = 'COCA_TERMINAL'

const ZSH_INTEGRATION = String.raw`# Coca shell integration. Generated; do not edit.
if [[ -n "$COCA_USER_ZDOTDIR" && -r "$COCA_USER_ZDOTDIR/.zshrc" ]]; then
  source "$COCA_USER_ZDOTDIR/.zshrc"
elif [[ -r "$HOME/.zshrc" ]]; then
  source "$HOME/.zshrc"
fi

__coca_emit_prompt_marker() {
  printf '\033]633;A\a\033]633;P;Cwd=%s\a' "$PWD"
}

autoload -Uz add-zsh-hook 2>/dev/null
if typeset -f add-zsh-hook >/dev/null 2>&1; then
  add-zsh-hook precmd __coca_emit_prompt_marker
  add-zsh-hook chpwd __coca_emit_prompt_marker
fi
__coca_emit_prompt_marker
`

const BASH_INTEGRATION = String.raw`# Coca shell integration. Generated; do not edit.
if [[ -r "$HOME/.bashrc" ]]; then
  source "$HOME/.bashrc"
fi

__coca_emit_prompt_marker() {
  printf '\033]633;A\a\033]633;P;Cwd=%s\a' "$PWD"
}

case ";$PROMPT_COMMAND;" in
  *"__coca_emit_prompt_marker"*) ;;
  ";;") PROMPT_COMMAND="__coca_emit_prompt_marker" ;;
  *) PROMPT_COMMAND="__coca_emit_prompt_marker;\${PROMPT_COMMAND}" ;;
esac
__coca_emit_prompt_marker
`

function shellName(shellPath: string): string {
  return path
    .basename(shellPath)
    .replace(/\.exe$/i, '')
    .toLowerCase()
}

export function pickDefaultShell(): string {
  const overrideShell = process.env.COCA_SHELL
  if (overrideShell) return overrideShell
  if (process.platform === 'win32') {
    if (process.env.ComSpec) return process.env.ComSpec
    const candidates = [
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      'cmd.exe',
    ]
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate
    }
    return 'powershell.exe'
  }
  if (process.env.SHELL && fs.existsSync(process.env.SHELL)) return process.env.SHELL
  const posixCandidates = [
    '/bin/zsh',
    '/bin/bash',
    '/usr/bin/zsh',
    '/usr/bin/bash',
    '/usr/local/bin/zsh',
  ]
  for (const candidate of posixCandidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  return '/bin/sh'
}

function shellIntegrationRoot(): string {
  const root = path.join(os.homedir(), '.cache', 'coca', 'shell-integration')
  fs.mkdirSync(root, { recursive: true })
  return root
}

function writeIfChanged(filePath: string, content: string): void {
  try {
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8') === content) return
    fs.writeFileSync(filePath, content, { mode: 0o600 })
  } catch {
    // Shell integration is best-effort; the terminal should still open without it.
  }
}

export function buildShellLaunchConfig(shell: string, cwd: string): ShellLaunchConfig {
  // Strip Electron host-internal and daemon secret vars; keep user shell vars and COCA_TERMINAL integration vars.
  const env: Record<string, string> = {
    ...scrubPtyEnv(process.env),
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    [COCA_TERMINAL_ENV]: '1',
  }
  const name = shellName(shell)
  const args: string[] = []

  try {
    const root = shellIntegrationRoot()
    if (name === 'zsh') {
      const dir = path.join(root, 'zsh')
      fs.mkdirSync(dir, { recursive: true })
      const existingZdotdir = env.ZDOTDIR
      if (existingZdotdir) env.COCA_USER_ZDOTDIR = existingZdotdir
      env.ZDOTDIR = dir
      writeIfChanged(path.join(dir, '.zshrc'), ZSH_INTEGRATION)
      args.push('-i')
    } else if (name === 'bash') {
      const dir = path.join(root, 'bash')
      fs.mkdirSync(dir, { recursive: true })
      const rcfile = path.join(dir, 'bashrc')
      writeIfChanged(rcfile, BASH_INTEGRATION)
      args.push('--rcfile', rcfile, '-i')
    }
  } catch {
    // Keep terminal creation resilient if the integration directory cannot be created.
  }

  env.PWD = cwd || env.PWD || os.homedir()
  return { shell, args, env }
}
