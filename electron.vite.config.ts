import path from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'electron-vite'
import solidPlugin from '@solidjs/vite-plugin'

const rootDir = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  main: {
    build: {
      externalizeDeps: false,
      outDir: 'out/main',
      rollupOptions: {
        input: {
          index: path.resolve(rootDir, 'electron/main.ts'),
          piSidecar: path.resolve(rootDir, 'electron/pi/sidecar.ts'),
        },
        external: [
          'node:sqlite',
          '@lydell/node-pty',
          'better-sqlite3',
          '@earendil-works/pi-coding-agent',
          /^@earendil-works\/pi-codemode(\/.*)?$/,
          /^@earendil-works\/pi-env(\/.*)?$/,
          /^@earendil-works\/pi-images(\/.*)?$/,
          /^quickjs-wasi(\/.*)?$/,
          '@ff-labs/fff-node',
          'ffi-rs',
        ],
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: false,
      outDir: 'out/preload',
      rollupOptions: {
        input: {
          index: path.resolve(rootDir, 'electron/preload.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].js',
        },
      },
    },
  },
  renderer: {
    root: '.',
    plugins: [tailwindcss(), solidPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, 'src'),
        '@icons': path.resolve(rootDir, 'icons'),
      },
    },
    build: {
      outDir: 'out/renderer',
      rollupOptions: {
        input: {
          index: path.resolve(rootDir, 'index.html'),
        },
      },
    },
  },
})
