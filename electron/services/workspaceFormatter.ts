import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { z } from 'zod'

const binFieldSchema = z.object({
  bin: z.union([z.string(), z.record(z.string(), z.string())]),
})

/**
 * The workspace's own oxfmt entry script, found the way Node resolves `oxfmt` from the
 * workspace (its node_modules, then ancestors'). Null when the workspace has none.
 */
export function resolveWorkspaceOxfmt(cwd: string): string | null {
  let manifestPath: string
  try {
    manifestPath = createRequire(path.join(cwd, 'noop.js')).resolve('oxfmt/package.json')
  } catch {
    return null
  }
  const parsed = binFieldSchema.safeParse(JSON.parse(fs.readFileSync(manifestPath, 'utf-8')))
  if (!parsed.success) return null
  const { bin } = parsed.data
  const rel = typeof bin === 'string' ? bin : bin.oxfmt
  return rel ? path.resolve(path.dirname(manifestPath), rel) : null
}

/**
 * Formats `source` (the content of `filePath`) with the workspace's own oxfmt. Runs its entry
 * script with this process's Node (Electron as Node), so no shell, `.cmd` shim or `npx` is
 * involved: `npx` with piped stdin assumes `--yes` and would download and run oxfmt from the
 * registry in a workspace that does not have it.
 */
export function formatWithWorkspaceOxfmt(cwd: string, filePath: string, source: string): string {
  const entry = resolveWorkspaceOxfmt(cwd)
  if (!entry) {
    throw new Error('oxfmt is not installed in this workspace; format on save uses its own oxfmt.')
  }
  return execFileSync(process.execPath, [entry, '--stdin-filepath', filePath], {
    cwd,
    timeout: 15_000,
    input: source,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    windowsHide: true,
  })
}
