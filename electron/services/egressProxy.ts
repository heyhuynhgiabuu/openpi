import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { LookupAddress } from 'node:dns'
import http from 'node:http'
import type net from 'node:net'
import type { PermissionRule } from '../../src/lib/permissionTypes'
import { resolveAndValidatePublicHost } from './egressIpGuard'
import {
  evaluateEgressHost,
  matchesNoProxy,
  parseUpstreamProxyFromEnv,
  type UpstreamProxyConfig,
  type UpstreamProxyEndpoint,
} from './egressPolicy'
import {
  handleAllowedConnect,
  parseConnectAuthority,
  writeRawHttpError,
} from './egressProxyConnect'
import { forwardHttpProxyRequest } from './egressProxyHttp'

export interface EgressProxyEndpoint {
  port: number
  token: string
}

export interface EgressProxyHandle {
  isEnabled(): boolean
  ensureEndpoint(): Promise<EgressProxyEndpoint>
  stop(): Promise<void>
}

export interface CreateEgressProxyOptions {
  isEnabled: () => boolean
  getRules: () => readonly PermissionRule[]
  upstreamEnv?: NodeJS.ProcessEnv
  resolvePublicHost?: (host: string) => Promise<LookupAddress[]>
  connectTcp?: (options: net.NetConnectOpts) => net.Socket
  onBlocked?: (event: { host: string; port: number; reason: string }) => void
  onWarn?: (message: string) => void
}

function verifyBasicProxyAuth(
  headerValue: string | string[] | undefined,
  expectedBuf: Buffer
): boolean {
  if (typeof headerValue !== 'string') return false
  const actualBuf = Buffer.from(headerValue, 'utf8')
  if (actualBuf.length !== expectedBuf.length) return false
  return timingSafeEqual(actualBuf, expectedBuf)
}

export function createEgressProxy(options: CreateEgressProxyOptions): EgressProxyHandle {
  const resolvePublicHost =
    options.resolvePublicHost ?? ((host) => resolveAndValidatePublicHost(host))
  const activeSockets = new Set<net.Socket>()
  let server: http.Server | null = null
  let endpoint: EgressProxyEndpoint | null = null
  let expectedAuthBuf: Buffer | null = null
  let upstreamConfig: UpstreamProxyConfig | null = null
  let starting: Promise<EgressProxyEndpoint> | null = null
  let stopping: Promise<void> | null = null
  let epoch = 0
  let warnedHttpUnsupported = false
  let warnedHttpsUnsupported = false

  const trackSocket = (socket: net.Socket): void => {
    activeSockets.add(socket)
    socket.once('close', () => activeSockets.delete(socket))
  }

  const notifyBlocked = (host: string, port: number, reason: string): void => {
    options.onBlocked?.({ host, port, reason })
  }

  const resolveUpstream = (
    kind: 'http' | 'https',
    host: string,
    port: number
  ): { ok: true; proxy: UpstreamProxyEndpoint | null } | { ok: false; reason: string } => {
    if (!upstreamConfig) return { ok: true, proxy: null }
    if (matchesNoProxy(host, port, upstreamConfig.noProxy)) return { ok: true, proxy: null }
    const unsupported =
      kind === 'https'
        ? upstreamConfig.httpsUnsupportedReason
        : upstreamConfig.httpUnsupportedReason
    if (unsupported) {
      const alreadyWarned = kind === 'https' ? warnedHttpsUnsupported : warnedHttpUnsupported
      if (!alreadyWarned) {
        if (kind === 'https') warnedHttpsUnsupported = true
        else warnedHttpUnsupported = true
        options.onWarn?.(`[network-sandbox] ${unsupported}`)
      }
      return { ok: false, reason: unsupported }
    }
    const proxy = kind === 'https' ? upstreamConfig.https : upstreamConfig.http
    return { ok: true, proxy }
  }

  const handleHttpRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> => {
    if (
      !expectedAuthBuf ||
      !verifyBasicProxyAuth(req.headers['proxy-authorization'], expectedAuthBuf)
    ) {
      res.writeHead(407, {
        'Proxy-Authenticate': 'Basic realm="openpi"',
        'Content-Type': 'text/plain; charset=utf-8',
        Connection: 'close',
      })
      res.end('Proxy authentication required')
      return
    }
    await forwardHttpProxyRequest({
      req,
      res,
      getRules: options.getRules,
      resolveUpstream: (host, port) => resolveUpstream('http', host, port),
      resolvePublicHost,
      connectTcp: options.connectTcp,
      trackSocket,
      onBlocked: notifyBlocked,
    })
  }

  const handleConnect = (
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer
  ): void => {
    // Node's `http.Server` 'connect' hands off sockets with zero error listeners;
    // attach one immediately so client RST/EPIPE during handshake never crashes Main.
    clientSocket.on('error', () => {
      if (!clientSocket.destroyed) clientSocket.destroy()
    })
    trackSocket(clientSocket)
    if (
      !expectedAuthBuf ||
      !verifyBasicProxyAuth(req.headers['proxy-authorization'], expectedAuthBuf)
    ) {
      writeRawHttpError(
        clientSocket,
        '407 Proxy Authentication Required',
        'Proxy authentication required',
        [['Proxy-Authenticate', 'Basic realm="openpi"']]
      )
      return
    }
    const authority = parseConnectAuthority(req.url ?? '')
    if (!authority) {
      writeRawHttpError(clientSocket, '400 Bad Request', 'Invalid CONNECT authority')
      return
    }
    const decision = evaluateEgressHost(authority.host, authority.port, options.getRules())
    if (!decision.allowed) {
      notifyBlocked(decision.host, authority.port, decision.reason)
      writeRawHttpError(
        clientSocket,
        '403 Forbidden',
        `Blocked outbound request to ${decision.host}:${authority.port} (${decision.reason})`,
        [['X-OpenPi-Blocked-Host', decision.host]]
      )
      return
    }
    const upstreamChoice = resolveUpstream('https', decision.host, authority.port)
    if (!upstreamChoice.ok) {
      writeRawHttpError(clientSocket, '502 Bad Gateway', upstreamChoice.reason)
      return
    }
    void handleAllowedConnect({
      clientSocket,
      head,
      host: decision.host,
      port: authority.port,
      upstream: upstreamChoice.proxy,
      trackSocket,
      resolvePublicHost,
      connectTcp: options.connectTcp,
      onBlocked: notifyBlocked,
    }).catch(() => {
      if (!clientSocket.destroyed) clientSocket.destroy()
    })
  }

  async function startInternal(startEpoch: number): Promise<EgressProxyEndpoint> {
    const token = randomBytes(24).toString('hex')
    const authBuf = Buffer.from(
      `Basic ${Buffer.from(`openpi:${token}`).toString('base64')}`,
      'utf8'
    )
    const srv = http.createServer((req, res) => {
      void handleHttpRequest(req, res).catch(() => {
        if (!res.destroyed) res.destroy()
      })
    })
    srv.on('connection', trackSocket)
    srv.on('connect', handleConnect)

    await new Promise<void>((resolve, reject) => {
      const onErr = (err: Error) => reject(err)
      srv.once('error', onErr)
      srv.listen(0, '127.0.0.1', () => {
        srv.off('error', onErr)
        srv.on('error', (err) => {
          options.onWarn?.(`[network-sandbox] Egress proxy error: ${err.message}`)
        })
        resolve()
      })
    })

    try {
      const addr = srv.address()
      if (!addr || typeof addr === 'string') {
        throw new Error('Failed to bind local egress proxy on 127.0.0.1')
      }
      if (epoch !== startEpoch) {
        throw new Error('Local egress proxy stopped during startup')
      }
      const parsedUpstream = parseUpstreamProxyFromEnv(
        options.upstreamEnv ?? process.env,
        addr.port
      )
      server = srv
      expectedAuthBuf = authBuf
      upstreamConfig = parsedUpstream
      warnedHttpUnsupported = false
      warnedHttpsUnsupported = false
      endpoint = { port: addr.port, token }
      for (const warning of parsedUpstream.warnings) {
        options.onWarn?.(`[network-sandbox] ${warning}`)
      }
      return endpoint
    } catch (error) {
      srv.closeAllConnections()
      await new Promise<void>((resolve) => srv.close(() => resolve()))
      throw error
    }
  }

  return {
    isEnabled: () => options.isEnabled(),
    async ensureEndpoint(): Promise<EgressProxyEndpoint> {
      while (stopping) await stopping
      if (endpoint) return endpoint
      const myEpoch = epoch
      starting ??= startInternal(myEpoch).finally(() => {
        starting = null
      })
      return starting
    },
    async stop(): Promise<void> {
      epoch += 1
      if (stopping) return stopping
      stopping = (async () => {
        if (starting) await starting.catch(() => undefined)
        const current = server
        server = null
        endpoint = null
        expectedAuthBuf = null
        upstreamConfig = null
        for (const socket of activeSockets) {
          if (!socket.destroyed) socket.destroy()
        }
        activeSockets.clear()
        if (!current) return
        current.closeAllConnections()
        await new Promise<void>((resolve) => current.close(() => resolve()))
      })().finally(() => {
        stopping = null
      })
      return stopping
    },
  }
}
