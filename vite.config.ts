import path from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import solidPlugin from '@solidjs/vite-plugin'
import { defineConfig, type ProxyOptions } from 'vite'

const rootDir = fileURLToPath(new URL('.', import.meta.url))
const cocaDaemonUrl = process.env.COCA_DAEMON_URL?.trim()
const openpiDaemonUrl = process.env.OPENPI_DAEMON_URL?.trim()
const daemonTarget = cocaDaemonUrl || openpiDaemonUrl || 'http://127.0.0.1:8787'
const daemonUrlEnvName = cocaDaemonUrl ? 'COCA_DAEMON_URL' : 'OPENPI_DAEMON_URL'
const daemonUrl = new URL(daemonTarget)
if (daemonUrl.protocol !== 'http:' && daemonUrl.protocol !== 'https:') {
  throw new Error(
    `Invalid ${daemonUrlEnvName} protocol "${daemonUrl.protocol}" (expected http: or https:)`
  )
}
const daemonOrigin = daemonUrl.origin

function isLoopbackViteOrigin(origin: string, port: number): boolean {
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`
}

function createDaemonProxy(): Record<string, ProxyOptions> {
  const rewriteOrigin = (
    proxyReq: { getHeader(name: string): unknown; setHeader(name: string, value: string): void },
    req: { socket?: { localPort?: number } }
  ) => {
    const port = req.socket?.localPort
    const raw = proxyReq.getHeader('origin')
    const origin = typeof raw === 'string' ? raw : undefined
    if (port && origin && isLoopbackViteOrigin(origin, port)) {
      proxyReq.setHeader('origin', daemonOrigin)
    }
  }
  return {
    '/api': {
      target: daemonTarget,
      changeOrigin: true,
      ws: true,
      configure: (proxy) => {
        proxy.on('proxyReq', rewriteOrigin)
        proxy.on('proxyReqWs', rewriteOrigin)
      },
    },
  }
}

export default defineConfig({
  root: '.',
  plugins: [tailwindcss(), solidPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(rootDir, 'src'),
      '@icons': path.resolve(rootDir, 'icons'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: createDaemonProxy(),
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    proxy: createDaemonProxy(),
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
