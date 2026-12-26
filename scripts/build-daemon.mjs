import fs from 'node:fs'
import { build } from 'esbuild'

const forbidElectronPlugin = {
  name: 'forbid-electron',
  setup(buildCtx) {
    buildCtx.onResolve({ filter: /^electron(?:\/|$)/ }, (args) => ({
      errors: [
        {
          text: `Forbidden Electron import "${args.path}" reached from standalone bundle (imported by ${args.importer})`,
        },
      ],
    }))
  },
}

const forbidHeavyCliImportsPlugin = {
  name: 'forbid-heavy-cli-imports',
  setup(buildCtx) {
    buildCtx.onResolve(
      { filter: /^(?:@earendil-works\/|simple-git(?:\/|$)|ws(?:\/|$)|@lydell\/node-pty(?:\/|$))/ },
      (args) => ({
        errors: [
          {
            text: `Forbidden heavy import "${args.path}" reached from thin CLI bundle (imported by ${args.importer})`,
          },
        ],
      })
    )
  },
}

const forbidSqliteAndPiPlugin = {
  name: 'forbid-sqlite-and-pi',
  setup(buildCtx) {
    buildCtx.onResolve(
      { filter: /^(?:node:sqlite|@earendil-works\/|simple-git(?:\/|$)|ws(?:\/|$))/ },
      (args) => ({
        errors: [
          {
            text: `Forbidden import "${args.path}" reached from pty-host bundle (imported by ${args.importer})`,
          },
        ],
      })
    )
  },
}

await build({
  entryPoints: ['daemon/cli.ts'],
  outfile: 'out/daemon/index.js',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  banner: {
    js: "import { createRequire as __openpiCreateRequire } from 'node:module'; const require = __openpiCreateRequire(import.meta.url);",
  },
  plugins: [forbidElectronPlugin],
  external: [
    'node:sqlite',
    '@lydell/node-pty',
    'ws',
    '@earendil-works/pi-codemode',
    '@earendil-works/pi-codemode/*',
    '@earendil-works/pi-env',
    '@earendil-works/pi-env/*',
    '@earendil-works/pi-images',
    '@earendil-works/pi-images/*',
    '@earendil-works/gondolin',
    '@earendil-works/gondolin/*',
    'quickjs-wasi',
    'quickjs-wasi/*',
  ],
})

await build({
  entryPoints: ['daemon/cli/index.ts'],
  outfile: 'out/cli/index.js',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  banner: {
    js: '#!/usr/bin/env node\n',
  },
  plugins: [forbidElectronPlugin, forbidHeavyCliImportsPlugin],
  external: ['node:sqlite'],
})

await build({
  entryPoints: ['daemon/ptyHostEntry.ts'],
  outfile: 'out/pty-host/index.js',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  banner: {
    js: "import { createRequire as __cocaPtyRequire } from 'node:module'; const require = __cocaPtyRequire(import.meta.url);",
  },
  plugins: [forbidElectronPlugin, forbidSqliteAndPiPlugin],
  external: ['@lydell/node-pty'],
})

if (process.platform !== 'win32') {
  fs.chmodSync('out/cli/index.js', 0o755)
}

console.log(
  'Built standalone daemon bundle: out/daemon/index.js, thin CLI: out/cli/index.js, and pty-host: out/pty-host/index.js'
)
