import type { SessionReady } from '../lib/ipc'

export interface ParentStackEntry {
  path: string
  name: string | null
  cwd: string
}

interface SessionIndexNavigation {
  loadSessionIndex: () => Promise<void>
  selectedWorkspaceForQuery: () => string | null
}

interface SessionNavigationDeps {
  api: Pick<
    Window['openpi'],
    'pickWorkspace' | 'openSession' | 'resolveSubSessionPath' | 'newSession'
  >
  getReady: () => SessionReady | null
  getParentStack: () => ParentStackEntry[]
  setParentStack: (entries: ParentStackEntry[]) => void
  setError: (error: string | null) => void
  sessionIndex: SessionIndexNavigation
}

export function createSessionNavigation(deps: SessionNavigationDeps) {
  const openWorkspace = async () => {
    deps.setError(null)
    const picked = await deps.api.pickWorkspace()
    if (!picked.cancelled) deps.setParentStack([])
    await deps.sessionIndex.loadSessionIndex()
  }

  const openExistingSession = async (session: { path: string }) => {
    const previousStack = deps.getParentStack()
    deps.setError(null)
    deps.setParentStack([])
    try {
      await deps.api.openSession({ path: session.path })
    } catch (error) {
      deps.setParentStack(previousStack)
      throw error
    }
  }

  const openSubSession = async (taskId: string | null): Promise<boolean> => {
    const current = deps.getReady()
    const cwd = current?.cwd
    if (!cwd || !taskId) return false
    const sessionPath = taskId.startsWith('durable://')
      ? taskId
      : await deps.api.resolveSubSessionPath({ cwd, taskId })
    if (!sessionPath) return false
    const stack = deps.getParentStack()
    const currentPath = current.sessionFile
    const nextStack =
      currentPath && (stack.length === 0 || stack[stack.length - 1]?.path !== currentPath)
        ? [...stack, { path: currentPath, name: current.sessionName ?? null, cwd }]
        : stack
    deps.setParentStack(nextStack)
    deps.setError(null)
    try {
      await deps.api.openSession({ path: sessionPath })
      return true
    } catch (error) {
      deps.setParentStack(stack)
      throw error
    }
  }

  const popToParent = async (): Promise<void> => {
    const stack = deps.getParentStack()
    const target = stack[stack.length - 1]
    if (!target) return
    deps.setParentStack(stack.slice(0, -1))
    deps.setError(null)
    try {
      await deps.api.openSession({ path: target.path })
    } catch (error) {
      deps.setParentStack(stack)
      throw error
    }
  }

  // The workspace a new session would be created in — also the rule callers
  // use to decide whether worktree creation is even offered.
  const newSessionTarget = () => {
    const ready = deps.getReady()
    return deps.sessionIndex.selectedWorkspaceForQuery() ?? ready?.rootCwd ?? ready?.cwd
  }

  const createNewSession = async (
    mode?: 'local' | 'worktree',
    baseBranch?: string,
    executionBackend?: 'local' | 'gondolin'
  ) => {
    const previousStack = deps.getParentStack()
    deps.setError(null)
    const cwd = newSessionTarget()
    if (!cwd) return
    deps.setParentStack([])
    try {
      if (executionBackend !== undefined) {
        await deps.api.newSession(cwd, mode, baseBranch, executionBackend)
      } else {
        await deps.api.newSession(cwd, mode, baseBranch)
      }
    } catch (error) {
      deps.setParentStack(previousStack)
      deps.setError(error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  return {
    openWorkspace,
    openExistingSession,
    openSubSession,
    popToParent,
    createNewSession,
    newSessionTarget,
  }
}
