import type { LookupAddress } from 'node:dns'
import net from 'node:net'
import {
  matchesNoProxy,
  parseUpstreamProxyFromEnv,
  type UpstreamProxyEndpoint,
} from './egressUpstreamProxy'

const MAX_CONNECT_HEADER_BYTES = 16_384

export function raceResolveHost(
  resolveHost: (host: string) => Promise<LookupAddress[]>,
  host: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<LookupAddress[]> {
  return new Promise((resolve, reject) => {
    let settled = false
    const onAbort = () => done(() => reject(new DOMException('Request aborted', 'AbortError')))
    const timer = setTimeout(
      () => done(() => reject(new Error(`DNS lookup timed out after ${timeoutMs}ms`))),
      timeoutMs
    )
    const done = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    resolveHost(host).then(
      (addrs) => done(() => resolve(addrs)),
      (err: unknown) => done(() => reject(err instanceof Error ? err : new Error(String(err))))
    )
  })
}

export function selectUpstreamProxy(
  url: URL,
  host: string,
  port: number,
  env: NodeJS.ProcessEnv
): UpstreamProxyEndpoint | null {
  const cfg = parseUpstreamProxyFromEnv(env, 0)
  if (matchesNoProxy(host, port, cfg.noProxy)) return null
  if (url.protocol === 'https:') {
    if (!cfg.https && cfg.httpsUnsupportedReason) throw new Error(cfg.httpsUnsupportedReason)
    return cfg.https
  }
  if (!cfg.http && cfg.httpUnsupportedReason) throw new Error(cfg.httpUnsupportedReason)
  return cfg.http
}

export function openConnectSocket(
  proxy: UpstreamProxyEndpoint,
  targetHost: string,
  targetPort: number,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Request aborted', 'AbortError'))
      return
    }
    const socket = net.connect({ host: proxy.hostname, port: proxy.port })
    let settled = false
    let buffered = Buffer.alloc(0)
    let timer: ReturnType<typeof setTimeout> | null = null

    const cleanup = (): void => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      socket.off('connect', onConnect)
      socket.off('data', onData)
      socket.off('error', onError)
      socket.off('close', onClose)
      signal?.removeEventListener('abort', onAbort)
    }
    const fail = (err: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      if (!socket.destroyed) socket.destroy()
      reject(err)
    }
    const onTimeout = () => fail(new Error('Upstream proxy CONNECT timed out'))
    const onError = () => fail(new Error('Upstream proxy connection failed'))
    const onClose = () => fail(new Error('Upstream proxy closed before CONNECT'))
    const onAbort = () => fail(new DOMException('Request aborted', 'AbortError'))

    const onData = (chunk: Buffer): void => {
      if (settled) return
      buffered = Buffer.concat([buffered, chunk])
      const sep = buffered.indexOf('\r\n\r\n')
      if (sep === -1) {
        if (buffered.length > MAX_CONNECT_HEADER_BYTES) {
          fail(new Error('Upstream proxy response headers too large'))
        }
        return
      }
      const firstLine = buffered.subarray(0, sep).toString('latin1').split('\r\n', 1)[0] ?? ''
      const match = /^HTTP\/1\.[01]\s+(\d{3})(?:\s|$)/.exec(firstLine)
      if (!match || match[1] !== '200') {
        fail(new Error(`Upstream proxy rejected CONNECT (${firstLine || 'invalid response'})`))
        return
      }
      const leftover = buffered.subarray(sep + 4)
      settled = true
      // Pause BEFORE removing the data listener and unshifting so Node does not drain
      // coalesced post-CONNECT bytes during the microtask handoff to `tls.connect`.
      socket.pause()
      cleanup()
      if (leftover.length > 0) socket.unshift(leftover)
      resolve(socket)
    }

    const onConnect = (): void => {
      if (settled || socket.destroyed) return
      const authority = `${targetHost.includes(':') ? `[${targetHost}]` : targetHost}:${targetPort}`
      const lines = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`]
      if (proxy.proxyAuthorization) lines.push(`Proxy-Authorization: ${proxy.proxyAuthorization}`)
      lines.push('', '')
      socket.write(lines.join('\r\n'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    // Wall-clock deadline (not `socket.setTimeout` idle timer) so a trickling proxy cannot stall CONNECT.
    timer = setTimeout(onTimeout, Math.max(1, timeoutMs))
    socket.on('error', onError)
    socket.once('close', onClose)
    socket.on('data', onData)
    socket.once('connect', onConnect)
  })
}
