interface BlockedPathResult {
  blocked: Array<{ path: string; violation: { reason: string } }>
}

interface ProtectedGuardDeps {
  filterBlockedPaths: (paths: string[], cwd: string) => BlockedPathResult
}

interface PathspecExpander {
  filesUnderPathspecs: (cwd: string, paths: string[]) => Promise<string[]>
}

/**
 * Refuses a Git action when any path it reaches is covered by a hard protected-path rule.
 * Pass the expanded file list (`filesUnderPathspecs`) for actions that accept directories. Call it before any
 * confirm dialog, so the user is never asked to approve something that will be refused.
 * Unstaging is deliberately not guarded: it only touches the index, and it is how an
 * accidentally staged protected file gets taken back out.
 */
export function assertNotProtected(
  deps: ProtectedGuardDeps,
  paths: string[],
  cwd: string,
  action: string
): void {
  const first = deps.filterBlockedPaths(paths, cwd).blocked[0]
  if (first) {
    throw new Error(`Cannot ${action} protected path ${first.path}: ${first.violation.reason}`)
  }
}

/** `assertNotProtected` over the paths plus every file they reach (a directory's contents). */
export async function assertReachNotProtected(
  deps: ProtectedGuardDeps,
  git: PathspecExpander,
  paths: string[],
  cwd: string,
  action: string
): Promise<void> {
  const reached = await git.filesUnderPathspecs(cwd, paths)
  assertNotProtected(deps, [...new Set([...paths, ...reached])], cwd, action)
}
