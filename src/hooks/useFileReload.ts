export interface FileReadResult {
  content: string
  truncated: boolean
}

interface FileReloadOptions {
  path: () => string
  cwd: () => string
  canRead: () => boolean
  isClean: () => boolean
  apply: (result: FileReadResult | null) => void
}

/**
 * Guarded re-read of a previewed file: the result is applied only when the
 * file is still clean and no newer read/load for another path or cwd has
 * started since this request was issued (`invalidate` bumps the epoch).
 */
export function useFileReload(options: FileReloadOptions) {
  let generation = 0

  const refresh = () => {
    if (!options.canRead() || !options.isClean()) return
    const relPath = options.path()
    const cwd = options.cwd()
    const request = ++generation
    void window.openpi
      .readFile(relPath, cwd)
      .then((result) => {
        if (
          request !== generation ||
          relPath !== options.path() ||
          cwd !== options.cwd() ||
          !options.isClean()
        ) {
          return
        }
        options.apply(result)
      })
      .catch(() => {})
  }

  const invalidate = () => {
    generation += 1
  }

  return { refresh, invalidate }
}
