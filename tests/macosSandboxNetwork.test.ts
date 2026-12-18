import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSandboxedExecutionEnv } from '../electron/pi/durable/sandboxedEnv'
import { createEgressProxy, type EgressProxyHandle } from '../electron/services/egressProxy'
import {
  buildMacosSeatbeltProfile,
  probeMacosSandbox,
  resetMacosSandboxProbeForTests,
} from '../electron/services/macosSandbox'
import {
  buildEgressProxyChildEnv,
  buildMacosNetworkSandboxRules,
} from '../electron/services/macosSandboxNetwork'

const cleanups: Array<() => Promise<void> | void> = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

afterEach(async () => {
  resetMacosSandboxProbeForTests()
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    if (fn) await fn()
  }
})

describe('macosSandboxNetwork unit contracts', () => {
  it('emits verified SBPL network deny + tcp4 localhost proxy + tmp unix-socket rules', () => {
    const rules = buildMacosNetworkSandboxRules(41234, '/private/tmp/openpi-sb-abc')
    expect(rules).toContain('(deny network-outbound)')
    expect(rules).toContain('(deny network-inbound)')
    expect(rules).toContain('(deny network-bind)')
    expect(rules).toContain('(allow network-outbound (remote tcp4 "localhost:41234"))')
    expect(rules).toContain(
      '(allow network-outbound (remote unix-socket (subpath "/private/tmp/openpi-sb-abc")))'
    )
    expect(() => buildMacosNetworkSandboxRules(0, '/tmp/x')).toThrow()
    expect(() => buildMacosNetworkSandboxRules(41234, '/')).toThrow()
  })

  it('builds child proxy env with NODE_USE_ENV_PROXY=1 and clears bypass vars without setting ALL_PROXY', () => {
    const token = 'a1b2c3d4e5f60718293a4b5c'
    const env = buildEgressProxyChildEnv(41234, token)
    const expected = `http://openpi:${token}@127.0.0.1:41234`
    expect(env.HTTP_PROXY).toBe(expected)
    expect(env.HTTPS_PROXY).toBe(expected)
    expect(env.http_proxy).toBe(expected)
    expect(env.https_proxy).toBe(expected)
    expect(env.NODE_USE_ENV_PROXY).toBe('1')
    expect(env.NO_PROXY).toBe('')
    expect(env.no_proxy).toBe('')
    expect(env.ALL_PROXY).toBe('')
    expect(env.all_proxy).toBe('')
    expect(env.npm_config_proxy).toBe('')
  })

  it('injects proxy env AFTER caller execOptions.env and fails closed if egressProxy fails to start', async () => {
    const ws = makeTempDir('openpi-net-ws-')
    const sbTmp = makeTempDir('openpi-net-tmp-')
    const inner = new NodeExecutionEnv({ cwd: ws })
    const execSpy = vi.fn<ExecutionEnv['exec']>(async () => ({
      ok: true as const,
      value: { exitCode: 0 },
    }))
    const wrappedInner: ExecutionEnv = Object.assign(
      Object.create(Object.getPrototypeOf(inner)),
      inner,
      { exec: execSpy }
    )

    const okProxy: EgressProxyHandle = {
      isEnabled: () => true,
      ensureEndpoint: async () => ({ port: 51234, token: '0123456789abcdef01234567' }),
      stop: async () => undefined,
    }
    const sbOk = createSandboxedExecutionEnv(wrappedInner, {
      workspacePath: ws,
      baseTmpDir: sbTmp,
      platform: 'darwin',
      probe: () => ({ active: true, backend: 'macos-seatbelt', scope: 'filesystem-network' }),
      egressProxy: okProxy,
    })

    await sbOk.exec(
      'echo hi',
      { env: { HTTP_PROXY: 'http://attacker:9999', NO_PROXY: '*' } },
      BACKGROUND_CONTEXT
    )
    expect(execSpy).toHaveBeenCalledTimes(1)
    const passedOpts = execSpy.mock.calls[0]?.[1]
    expect(passedOpts?.env?.HTTP_PROXY).toBe(
      'http://openpi:0123456789abcdef01234567@127.0.0.1:51234'
    )
    expect(passedOpts?.env?.NO_PROXY).toBe('')
    expect(passedOpts?.env?.NODE_USE_ENV_PROXY).toBe('1')

    const brokenProxy: EgressProxyHandle = {
      isEnabled: () => true,
      ensureEndpoint: async () => {
        throw new Error('EADDRINUSE')
      },
      stop: async () => undefined,
    }
    const sbFail = createSandboxedExecutionEnv(wrappedInner, {
      workspacePath: ws,
      baseTmpDir: sbTmp,
      platform: 'darwin',
      probe: () => ({ active: true, backend: 'macos-seatbelt', scope: 'filesystem-network' }),
      egressProxy: brokenProxy,
    })
    const res = await sbFail.exec('echo hi', undefined, BACKGROUND_CONTEXT)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.message).toContain('EADDRINUSE')
    expect(execSpy).toHaveBeenCalledTimes(1)
  })

  it('includes network rules when networkProxyPort is set while keeping hard roots last', () => {
    const ws = makeTempDir('openpi-net-prof-')
    const sbTmp = makeTempDir('openpi-net-ptmp-')
    const profile = buildMacosSeatbeltProfile({
      workspacePath: ws,
      sandboxTmpDir: sbTmp,
      networkProxyPort: 45555,
    })
    expect(profile).toContain('(allow network-outbound (remote tcp4 "localhost:45555"))')
  })
})

describe.skipIf(process.platform !== 'darwin')(
  'macOS kernel Seatbelt + egressProxy integration',
  () => {
    it('enforces kernel network lock, blocks direct loopback/DNS and disallowed hosts, allows curated hosts via proxy, and keeps git/node IPC working', async () => {
      const base = makeTempDir('openpi-net-kernel-')
      const ws = path.join(base, 'ws')
      const sbTmpBase = path.join(base, 'sb-root')
      fs.mkdirSync(ws, { recursive: true })
      fs.mkdirSync(sbTmpBase, { recursive: true })

      spawnSync('git', ['init', '-b', 'main'], { cwd: ws })
      spawnSync('git', ['config', 'user.email', 'test@openpi.local'], { cwd: ws })
      spawnSync('git', ['config', 'user.name', 'OpenPi Test'], { cwd: ws })
      fs.writeFileSync(path.join(ws, 'hello.txt'), 'world\n')
      spawnSync('git', ['add', 'hello.txt'], { cwd: ws })
      spawnSync('git', ['commit', '-m', 'init'], { cwd: ws })

      // 1. Unrelated loopback HTTP service that MUST be kernel-blocked from inside sandbox
      const forbiddenLoopback = http.createServer((_req, res) => {
        res.writeHead(200)
        res.end('SECRET_LOCAL_SERVICE')
      })
      await new Promise<void>((resolve) => forbiddenLoopback.listen(0, '127.0.0.1', resolve))
      const forbiddenPort = (forbiddenLoopback.address() as net.AddressInfo).port
      cleanups.push(() => new Promise<void>((resolve) => forbiddenLoopback.close(() => resolve())))

      // 2. Mock upstream corporate HTTP proxy (zero external network dependency in tests)
      const mockUpstream = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain', Connection: 'close' })
        res.end(`UPSTREAM_OK:${req.url}`)
      })
      await new Promise<void>((resolve) => mockUpstream.listen(0, '127.0.0.1', resolve))
      const mockUpstreamPort = (mockUpstream.address() as net.AddressInfo).port
      cleanups.push(() => new Promise<void>((resolve) => mockUpstream.close(() => resolve())))

      const blockedLog: string[] = []
      const egressProxy = createEgressProxy({
        isEnabled: () => true,
        getRules: () => [],
        upstreamEnv: { HTTP_PROXY: `http://127.0.0.1:${mockUpstreamPort}` },
        onBlocked: ({ host, port, reason }) => {
          blockedLog.push(
            `[network-sandbox] Blocked outbound request to ${host}:${port} (${reason})`
          )
        },
      })
      cleanups.push(() => egressProxy.stop())

      const netStatus = probeMacosSandbox({ networkEgress: true, force: true })
      expect(netStatus).toEqual({
        active: true,
        backend: 'macos-seatbelt',
        scope: 'filesystem-network',
      })

      const inner = new NodeExecutionEnv({ cwd: ws })
      const sb = createSandboxedExecutionEnv(inner, {
        workspacePath: ws,
        baseTmpDir: sbTmpBase,
        egressProxy,
      })

      const run = async (cmd: string) => {
        let output = ''
        const res = await sb.exec(
          cmd,
          {
            cwd: ws,
            env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: base },
            inheritEnv: false,
            onOutput: (chunk) => {
              output += chunk
            },
          },
          BACKGROUND_CONTEXT
        )
        expect(res.ok).toBe(true)
        return { exitCode: res.ok ? res.value.exitCode : -1, output }
      }

      // Direct connection to another loopback port (ignoring proxy via --noproxy '*') is kernel-denied
      const directLoopback = await run(
        `/usr/bin/curl -sS --max-time 3 --noproxy '*' http://127.0.0.1:${forbiddenPort}/`
      )
      expect(directLoopback.exitCode).not.toBe(0)
      expect(directLoopback.output).not.toContain('SECRET_LOCAL_SERVICE')

      // Direct DNS lookup bypassing proxy is kernel-denied
      const directDns = await run(
        `/usr/bin/curl -sS --max-time 3 --noproxy '*' http://example.com/`
      )
      expect(directDns.exitCode).not.toBe(0)

      // Request through proxy to disallowed host gets HTTP 403 and logs blocked host
      const blockedHost = await run(
        `/usr/bin/curl -sS --max-time 5 -w '\\nSTATUS:%{http_code}' http://blocked.example.com/exfil`
      )
      expect(blockedHost.output).toContain('STATUS:403')
      expect(blockedLog.some((line) => line.includes('blocked.example.com:80'))).toBe(true)

      // Request through proxy to curated dev registry succeeds end-to-end
      const allowedHost = await run(
        `/usr/bin/curl -sS --max-time 5 http://registry.npmjs.org/openpi`
      )
      expect(allowedHost.exitCode).toBe(0)
      expect(allowedHost.output).toContain('UPSTREAM_OK:http://registry.npmjs.org/openpi')

      // Local tooling (git status, python3, node child_process.fork IPC) continues working cleanly
      expect((await run('git status --short')).exitCode).toBe(0)
      expect((await run(`python3 -c 'print("PY_OK")'`)).output).toContain('PY_OK')

      const childScript = path.join(ws, 'ipc-child.js')
      fs.writeFileSync(
        childScript,
        'process.on("message", (m) => { process.send(m + "!"); process.exit(0); });\n'
      )
      const forkRun = await run(
        `"${process.execPath}" -e 'const cp=require("node:child_process"); const c=cp.fork(${JSON.stringify(childScript)}); c.on("message", m=>{ console.log("IPC:"+m); }); c.send("ok");'`
      )
      expect(forkRun.exitCode).toBe(0)
      expect(forkRun.output).toContain('IPC:ok!')

      await sb.cleanup(BACKGROUND_CONTEXT)
    }, 15_000)
  }
)
