import http from 'node:http'
import net from 'node:net'
import { createEgressProxy, type EgressProxyHandle } from '../../electron/services/egressProxy'

export function closeServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => {
    if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') {
      ;(server as http.Server).closeAllConnections()
    }
    server.close(() => resolve())
  })
}

export async function listenHttp(
  cleanups: Array<() => Promise<void>>,
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address() as net.AddressInfo
  cleanups.push(() => closeServer(server))
  return { server, port: addr.port }
}

export function sendRawProxyRequest(
  port: number,
  rawRequest: string
): Promise<{ statusCode: number; headers: Record<string, string>; body: string }> {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: '127.0.0.1', port }, () => {
      sock.write(rawRequest)
    })
    let data = ''
    sock.on('data', (chunk) => {
      data += chunk.toString('utf8')
    })
    sock.on('error', reject)
    sock.on('end', () => {
      const [head = '', ...rest] = data.split('\r\n\r\n')
      const lines = head.split('\r\n')
      const statusMatch = /^HTTP\/1\.[01]\s+(\d{3})/.exec(lines[0] ?? '')
      const headers: Record<string, string> = {}
      for (const line of lines.slice(1)) {
        const idx = line.indexOf(':')
        if (idx > 0) headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim()
      }
      resolve({
        statusCode: statusMatch ? Number(statusMatch[1]) : 0,
        headers,
        body: rest.join('\r\n\r\n'),
      })
    })
  })
}

export function authHeader(token: string): string {
  return `Basic ${Buffer.from(`openpi:${token}`).toString('base64')}`
}

export async function startProxy(
  cleanups: Array<() => Promise<void>>,
  opts: Parameters<typeof createEgressProxy>[0]
): Promise<{ handle: EgressProxyHandle; port: number; token: string }> {
  const handle = createEgressProxy(opts)
  cleanups.push(() => handle.stop())
  const ep = await handle.ensureEndpoint()
  return { handle, ...ep }
}
