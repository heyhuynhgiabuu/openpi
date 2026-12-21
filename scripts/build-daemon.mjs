import { build } from 'esbuild'

const forbidElectronPlugin = {
  name: 'forbid-electron',
  setup(buildCtx) {
    buildCtx.onResolve({ filter: /^electron(?:\/|$)/ }, (args) => ({
      errors: [
        {
          text: `Forbidden Electron import "${args.path}" reached from standalone daemon bundle (imported by ${args.importer})`,
        },
      ],
    }))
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
    'quickjs-wasi',
    'quickjs-wasi/*',
  ],
})

console.log('Built standalone daemon bundle: out/daemon/index.js')
