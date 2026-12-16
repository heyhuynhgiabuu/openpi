import { execFileSync } from 'node:child_process'

/** Default timeout (seconds) for agent `bash` commands when the model omits `timeout`. */
export const DEFAULT_BASH_TIMEOUT_SEC = 5 * 60

/** Non-interactive SSH command for `git` so remote fetches/pushes fail instead of hanging on prompts. */
export const QUIET_GIT_SSH = 'ssh -o BatchMode=yes -o ConnectTimeout=10'

const WRAPPER_RE =
  /^(?:\w+=(?:'[^']*'|"[^"]*"|\S*)\s+|env\s+|exec\s+|nohup\s+|time\s+|sudo\s+|npx\s+(?:-y\s+|--yes\s+)?|bunx\s+|(?:pnpm|yarn)\s+(?:exec|dlx)\s+|bundle\s+exec\s+)/

const DEV_SCRIPT_RE =
  /^(?:npm|pnpm|yarn|bun)(?:\s+(?:--filter|-F|-C|--prefix|--dir|--cwd)\s+\S+|\s+-r|\s+--recursive)*\s+(?:run\s+)?(dev|start|serve|watch)\b/

const FOREGROUND_SERVER_PATTERNS: readonly RegExp[] = [
  /^(?:\S*\/)?vite(?=\s*$|\s+(?:dev|serve|preview)\b|\s+-)/,
  /^(?:\S*\/)?(?:next|astro|nuxt|nuxi|remix|wrangler|webpack|ng|eleventy|hugo|jekyll)\s+(?:dev|serve|server|start)\b/,
  /^(?:\S*\/)?rails\s+(?:s|server)\b/,
  /^bin\/dev\b/,
  /^(?:\S*\/)?(?:nodemon|puma)\b/,
  /^tail\b.*\s-\w*[fF]/,
  /^python[\d.]*\s+-m\s+http\.server\b/,
]

const ALLOW_SERVER_TOKEN_RE = /^PI_ALLOW_SERVER=1(?:\s|$)/

/**
 * Return the segment of `command` that looks like a foreground dev server or watcher
 * (which would hang until timeout), or `undefined` if none matches.
 * Excludes backgrounded commands (`&`), `timeout ...`-wrapped commands, `PI_ALLOW_SERVER=1`-prefixed
 * segments, and build scripts.
 */
export function serverLike(command: string): string | undefined {
  const trimmed = command.trim()
  if (!trimmed || /(?:^|[^&])&\s*$/.test(trimmed)) return undefined
  for (const raw of trimmed.split(/&&|\|\||[;|\n(){}]/)) {
    let part = raw.trim()
    let allowServer = false
    for (let before = ''; before !== part;) {
      before = part
      if (ALLOW_SERVER_TOKEN_RE.test(part)) allowServer = true
      part = part.replace(WRAPPER_RE, '')
    }
    if (allowServer || !part || /^timeout\s/.test(part)) continue
    if (/(?:^|\s)--watch(?:\s|$|=(?!false|0))/.test(part)) return part
    if (DEV_SCRIPT_RE.test(part)) return part
    if (FOREGROUND_SERVER_PATTERNS.some((re) => re.test(part))) return part
  }
  return undefined
}

function hasGitSshCommandConfig(cwd: string): boolean {
  try {
    const out = execFileSync('git', ['config', '--get', 'core.sshCommand'], {
      cwd,
      encoding: 'utf8',
      timeout: 500,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return out.trim() !== ''
  } catch {
    return false
  }
}

/**
 * Environment additions for local agent `bash` so `ssh` and `git` fail fast instead of hanging
 * on hidden interactive prompts. Respects `GIT_SSH_COMMAND`, `GIT_SSH`, and `core.sshCommand`.
 */
export function quietSshEnv(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  checkGitConfig: (dir: string) => boolean = hasGitSshCommandConfig
): Record<string, string> {
  const out: Record<string, string> = { SSH_ASKPASS: '' }
  if (!env.GIT_SSH_COMMAND && !env.GIT_SSH && !checkGitConfig(cwd)) {
    out.GIT_SSH_COMMAND = QUIET_GIT_SSH
  }
  return out
}

export function formatBashTimeoutHint(timeoutSec: number, explicit: boolean): string {
  const unit =
    timeoutSec % 60 === 0
      ? `${timeoutSec / 60} minute${timeoutSec === 60 ? '' : 's'}`
      : `${timeoutSec} second${timeoutSec === 1 ? '' : 's'}`
  return `Command timed out after ${unit}${explicit ? '' : ' (default timeout)'}. Re-run with a longer \`timeout\` parameter if expected, or run long-lived servers/watchers in the terminal.`
}

export function formatServerLikeBlockError(suspect: string): string {
  return `Blocked foreground server/watcher command \`${suspect}\` to avoid hanging until timeout. Run long-lived servers in the terminal, pass \`timeout <= 60\`, wrap with \`timeout <sec> ...\`, background with \`&\`, or prefix that command with \`PI_ALLOW_SERVER=1\` if intentional.`
}
