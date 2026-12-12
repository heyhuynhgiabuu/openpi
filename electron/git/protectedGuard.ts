import type { GitIpcDeps } from './ipc'

/**
 * Refuses a Git action on a path covered by a hard protected-path rule. Call it before any
 * confirm dialog, so the user is never asked to approve something that will be refused.
 * Unstaging is deliberately not guarded: it only touches the index, and it is how an
 * accidentally staged protected file gets taken back out.
 */
export function assertNotProtected(
  deps: Pick<GitIpcDeps, 'filterBlockedPaths'>,
  filePath: string,
  cwd: string,
  action: string
): void {
  const first = deps.filterBlockedPaths([filePath], cwd).blocked[0]
  if (first) throw new Error(`Cannot ${action} protected path: ${first.violation.reason}`)
}
