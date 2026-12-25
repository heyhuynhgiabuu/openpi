import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'

const tempBundleDirs = new Set<string>()

/**
 * Returns `out/pty-host/index.js` when already built, or bundles `daemon/ptyHostEntry.ts`
 * into an isolated temp directory under `out/` so Vitest runs real detached `pty-host` tests
 * even in `CI / Verify` before `npm run build`.
 */
export async function ensurePtyHostTestBundle(): Promise<string> {
  const prebuilt = path.resolve(process.cwd(), 'out/pty-host/index.js')
  if (fs.existsSync(prebuilt)) return prebuilt
  const dir = path.resolve(
    process.cwd(),
    'out',
    `.test-pty-host-${process.pid}-${randomUUID().slice(0, 8)}`
  )
  fs.mkdirSync(dir, { recursive: true })
  tempBundleDirs.add(dir)
  const outfile = path.join(dir, 'index.mjs')
  await build({
    entryPoints: ['daemon/ptyHostEntry.ts'],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    banner: {
      js: "import { createRequire as __cocaPtyRequire } from 'node:module'; const require = __cocaPtyRequire(import.meta.url);",
    },
    external: ['@lydell/node-pty'],
  })
  return outfile
}

export function cleanupPtyHostTestBundles(): void {
  for (const dir of [...tempBundleDirs]) {
    tempBundleDirs.delete(dir)
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}
