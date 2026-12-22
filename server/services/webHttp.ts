import type { LookupAddress } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import zlib from 'node:zlib'
import type { Duplex, Readable } from 'node:stream'
import { createPinnedLookup } from './egressIpGuard'
import { openConnectSocket, raceResolveHost, selectUpstreamProxy } from './webHttpProxy'

const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_WIRE_BYTES = 1_048_576
const DEFAULT_MAX_DECODED_BYTES = 1_048_576

export class WebResponseTooLargeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WebResponseTooLargeError'
  }
}

export interface PinnedHttpRequestOptions {
  method: 'GET' | 'POST'
  url: URL
  headers?: Readonly<Record<string, string>>
  body?: string
  timeoutMs?: number
  maxWireBytes?: number
  maxDecodedBytes?: number
  signal?: AbortSignal
  resolveHost: (host: string) => Promise<LookupAddress[]>
  env?: NodeJS.ProcessEnv
}

export interface PinnedHttpResponse {
  status: number
  headers: http.IncomingHttpHeaders
  body: Buffer
  wireBytes: number
}

function bareHost(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
}

function defaultPort(url: URL): number {
  if (url.port) return Number(url.port)
  return url.protocol === 'https:' ? 443 : 80
}

function readBoundedResponse(
  res: http.IncomingMessage,
  maxWireBytes: number,
  maxDecodedBytes: number
): { promise: Promise<{ body: Buffer; wireBytes: number }>; cancel: () => void } {
  let decoder: zlib.Gunzip | zlib.Inflate | null = null
  let settled = false
  let abortStream: (err: Error) => void = () => undefined

  const promise = new Promise<{ body: Buffer; wireBytes: number }>((resolve, reject) => {
    const encodingHeader = res.headers['content-encoding']
    const encoding = (Array.isArray(encodingHeader) ? encodingHeader[0] : (encodingHeader ?? ''))
      .trim()
      .toLowerCase()
    if (encoding === 'gzip' || encoding === 'x-gzip') {
      decoder = zlib.createGunzip()
    } else if (encoding === 'deflate') {
      decoder = zlib.createInflate()
    } else if (encoding && encoding !== 'identity') {
      res.destroy()
      reject(new Error(`Unsupported content-encoding: ${encoding}`))
      return
    }

    let wireBytes = 0
    let decodedBytes = 0
    const chunks: Buffer[] = []

    abortStream = (err: Error): void => {
      if (settled) return
      settled = true
      decoder?.destroy()
      res.destroy()
      reject(err)
    }

    res.on('data', (chunk: Buffer) => {
      wireBytes += chunk.length
      if (wireBytes > maxWireBytes) {
        abortStream(new WebResponseTooLargeError(`Response exceeded ${maxWireBytes} wire bytes`))
      }
    })
    res.on('error', (err) => abortStream(err instanceof Error ? err : new Error(String(err))))

    const output: Readable = decoder ? res.pipe(decoder) : res
    if (decoder) {
      decoder.on('error', (err) => abortStream(new Error(`Decompression failed: ${err.message}`)))
    }
    output.on('data', (chunk: Buffer) => {
      decodedBytes += chunk.length
      if (decodedBytes > maxDecodedBytes) {
        abortStream(
          new WebResponseTooLargeError(`Response exceeded ${maxDecodedBytes} decoded bytes`)
        )
        return
      }
      chunks.push(chunk)
    })
    output.once('end', () => {
      if (settled) return
      settled = true
      resolve({ body: Buffer.concat(chunks), wireBytes })
    })
    output.once('close', () => {
      if (!settled) abortStream(new Error('Response stream closed prematurely'))
    })
  })

  return { promise, cancel: () => abortStream(new Error('Response cancelled')) }
}

/**
 * Single-hop pinned HTTP/HTTPS request (`maxRedirects = 0`).
 * IMPORTANT: Never pass `agent: false` or a custom `http.Agent` here — Node 22 only invokes
 * request-level `createConnection` with the default agent. `Connection: close` prevents pooling.
 */
export async function pinnedHttpRequest(
  options: PinnedHttpRequestOptions
): Promise<PinnedHttpResponse> {
  const { url, method } = options
  const host = bareHost(url.hostname)
  const port = defaultPort(url)
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const deadline = Date.now() + timeoutMs
  const maxWireBytes = options.maxWireBytes ?? DEFAULT_MAX_WIRE_BYTES
  const maxDecodedBytes = options.maxDecodedBytes ?? DEFAULT_MAX_DECODED_BYTES
  const upstream = selectUpstreamProxy(url, host, port, options.env ?? process.env)
  const isHttps = url.protocol === 'https:'

  if (options.signal?.aborted) {
    throw new DOMException('Request aborted', 'AbortError')
  }
  if (deadline - Date.now() <= 0) {
    throw new Error(`Request timed out after ${timeoutMs}ms`)
  }

  let preConnectedSocket: Duplex | null = null
  let absorbPreError: (() => void) | null = null
  let pinnedAddresses: LookupAddress[] | null = null
  if (upstream && isHttps) {
    const tunnel = await openConnectSocket(
      upstream,
      host,
      port,
      Math.max(1, deadline - Date.now()),
      options.signal
    )
    if (options.signal?.aborted) {
      tunnel.destroy()
      throw new DOMException('Request aborted', 'AbortError')
    }
    if (deadline - Date.now() <= 0) {
      tunnel.destroy()
      throw new Error(`Request timed out after ${timeoutMs}ms`)
    }
    preConnectedSocket = tls.connect({
      socket: tunnel,
      servername: net.isIP(host) ? undefined : host,
      rejectUnauthorized: true,
    })
    // Prevent an unhandled TLSSocket `error` crash if `transport.request` throws synchronously.
    absorbPreError = () => undefined
    preConnectedSocket.on('error', absorbPreError)
    tunnel.resume()
  } else if (!upstream) {
    pinnedAddresses = await raceResolveHost(options.resolveHost, host, timeoutMs, options.signal)
  }

  const headers: Record<string, string> = {
    'Accept-Encoding': 'gzip, deflate, identity',
    'User-Agent': 'OpenPi-Web/1.0',
    Connection: 'close',
    ...options.headers,
  }
  if (options.body !== undefined && headers['Content-Length'] === undefined) {
    headers['Content-Length'] = String(Buffer.byteLength(options.body, 'utf8'))
  }
  if (upstream && !isHttps && upstream.proxyAuthorization) {
    headers['Proxy-Authorization'] = upstream.proxyAuthorization
  }

  const reqOptions: http.RequestOptions =
    upstream && !isHttps
      ? {
          host: upstream.hostname,
          port: upstream.port,
          method,
          path: `${url.origin}${url.pathname}${url.search}`,
          headers: { ...headers, Host: url.host },
        }
      : {
          hostname: host,
          port,
          method,
          path: `${url.pathname}${url.search}`,
          headers,
          createConnection: () => {
            if (preConnectedSocket) return preConnectedSocket
            const lookup = createPinnedLookup(pinnedAddresses ?? [])
            const socket = net.connect({ host, port, lookup, autoSelectFamily: true })
            if (isHttps) {
              return tls.connect({
                socket,
                servername: net.isIP(host) ? undefined : host,
                rejectUnauthorized: true,
              })
            }
            return socket
          },
        }

  const transport = upstream && !isHttps ? http : isHttps ? https : http

  const remainingBeforeReq = deadline - Date.now()
  if (remainingBeforeReq <= 0) {
    preConnectedSocket?.destroy()
    throw new Error(`Request timed out after ${timeoutMs}ms`)
  }

  return new Promise<PinnedHttpResponse>((resolve, reject) => {
    let settled = false
    let cancelStream: (() => void) | null = null
    let req: http.ClientRequest | null = null

    const onAbort = () => fail(new DOMException('Request aborted', 'AbortError'))
    const timer = setTimeout(() => {
      fail(new Error(`Request timed out after ${timeoutMs}ms`))
    }, remainingBeforeReq)
    const cleanup = (): void => {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
    }
    const fail = (err: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      cancelStream?.()
      req?.destroy()
      preConnectedSocket?.destroy()
      reject(err)
    }

    if (options.signal?.aborted) {
      fail(new DOMException('Request aborted', 'AbortError'))
      return
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      req = transport.request(reqOptions, (res) => {
        const bounded = readBoundedResponse(res, maxWireBytes, maxDecodedBytes)
        cancelStream = bounded.cancel
        void bounded.promise
          .then(({ body, wireBytes }) => {
            if (settled) return
            settled = true
            cleanup()
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body, wireBytes })
          })
          .catch((err: unknown) => {
            fail(err instanceof Error ? err : new Error(String(err)))
          })
      })
      req.on('error', (err) => fail(err instanceof Error ? err : new Error(String(err))))
      if (absorbPreError) {
        preConnectedSocket?.off('error', absorbPreError)
        absorbPreError = null
      }
      if (options.body !== undefined) req.write(options.body)
      req.end()
    } catch (err) {
      fail(err instanceof Error ? err : new Error(String(err)))
    }
  })
}
