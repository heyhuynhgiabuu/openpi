import path from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import solidPlugin from '@solidjs/vite-plugin'
import { defineConfig } from 'vite'

const rootDir = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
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
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: path.resolve(rootDir, 'index.html'),
      },
    },
  },
})
