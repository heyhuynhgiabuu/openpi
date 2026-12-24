/**
 * High-risk shell command detection (defense-in-depth tripwire; not an OS sandbox).
 * Pure on purpose: the durable runtime's policy gate imports it outside Electron main.
 */

export const HIGH_RISK_COMMAND_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\brm\s+(-[^\s]*[rf][^\s]*|--recursive|--force)/,
    reason: 'recursive/forced file deletion',
  },
  { pattern: /\bgit\s+reset\s+--hard\b/, reason: 'Git hard reset discards local changes' },
  { pattern: /\bgit\s+clean\s+-[^\s]*[fd]/, reason: 'Git clean deletes untracked files' },
  {
    pattern: /\bgit\s+push\b[^\n]*\s(--force|-f|--force-with-lease)\b/,
    reason: 'force-push rewrites remote history',
  },
  { pattern: /\bgit\s+rebase\s+--abort\b/, reason: 'rebase abort rewrites the working tree state' },
  {
    pattern: /\b(?:sudo\s+)?(?:dd|mkfs|diskutil|fdisk)\b/,
    reason: 'disk-level command can destroy data',
  },
  { pattern: /\bchmod\s+-R\s+777\b/, reason: 'recursive world-writable permission change' },
  { pattern: /\bchown\s+-R\b/, reason: 'recursive ownership change' },
  // Secret exfiltration (env files, cloud/kube/ssh/pi credentials, environment dumps)
  {
    pattern:
      /(?:^|[\s"'/@=<])\.env(?:\*(?=$|[\s"'|&;)>])|\.(?!(?:example|sample|template|dist)\b)[A-Za-z0-9_.*-]+)?(?=$|[\s"'|&;)>])/i,
    reason: 'accessing .env secret file via shell is blocked',
  },
  {
    pattern:
      /(?:~\/|\/|\$\{?HOME\}?\/)(?:\.aws\/credentials|\.kube\/config|\.ssh\/id_[A-Za-z0-9_]+|\.netrc|\.git-credentials|\.pi\/agent\/auth(?:\.json)?)\b|(?:\/private)?\/etc\/(?:shadow|sudoers(?:\.d\b)?)\b/i,
    reason: 'accessing sensitive credential file via shell is blocked',
  },
  {
    pattern:
      /(?:(?:~\/|\/|\$\{?HOME\}?\/)(?:\.coca|\.openpi-daemon)[\\/]+|(?:Application\\?\s+Support[\\/]+|\.config[\\/]+|AppData[\\/]+[^\\/\s]+[\\/]+)(?:Coca|OpenPi|Electron)[\\/]+)(?:(?:coca|openpi)\.sqlite(?:-(?:wal|shm))?|ssh_known_hosts)\b/i,
    reason: 'accessing Coca application database or known_hosts via shell is blocked',
  },
  {
    pattern:
      /\bprintenv\b|(?:^|[;&|(`]\s*)env(?:\s+-[0u]\b|\s*$|\s*[|>&;)`])|\bexport\s+-p\b|\/proc\/self\/environ\b/,
    reason: 'dumping process environment variables can leak secrets',
  },
  // Pipe-to-shell / remote script execution (including path-qualified shells like /bin/sh)
  {
    pattern:
      /\b(?:curl|wget)\b[^\n|]*\|\s*(?:(?:sudo|env|command|tee\b[^\n|]*\||gunzip\b[^\n|]*\||base64\b[^\n|]*\|)\s*)*(?:\/[\w./-]+\/)?(?:ba|z|da|k|fi)?sh\b/i,
    reason: 'piping downloaded content directly into a shell is blocked',
  },
  {
    pattern:
      /\b(?:\/[\w./-]+\/)?(?:ba|z|da)?sh\s+<\(\s*(?:curl|wget)\b|\beval\s+["']?\$\(\s*(?:curl|wget)\b/i,
    reason: 'executing downloaded content directly in a shell is blocked',
  },
  // Cloud metadata SSRF targets (AWS/GCP/Azure/Alibaba IMDS + hex/decimal/octal/IPv6 encodings)
  {
    pattern:
      /\b(?:169\.254\.169\.254|169\.254\.170\.2|169\.254\.169\.123|100\.100\.100\.200|metadata\.google\.internal|metadata\.goog|0xa9fea9fe|2852039166|0251\.0376\.0251\.0376)\b|fd00:ec2::254|::ffff:(?:a9fe:a9fe|169\.254\.169\.254)/i,
    reason: 'accessing cloud instance metadata endpoint (SSRF) is blocked',
  },
]

const GITIGNORE_APPEND_RE =
  /^\s*echo\s+["']?\.env(?:\.[A-Za-z0-9_.*-]+|\*)?["']?\s*>>?\s*\.gitignore\s*$/i

export function highRiskShellReason(command: string): string | null {
  // POSIX shells delete backslash-newline continuations completely (joining adjacent tokens).
  const normalized = command.replace(/\\\r?\n/g, '')
  if (GITIGNORE_APPEND_RE.test(normalized)) return null
  for (const { pattern, reason } of HIGH_RISK_COMMAND_PATTERNS) {
    if (pattern.test(normalized)) return reason
  }
  return null
}
