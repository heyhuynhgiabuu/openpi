import { generateKeyPairSync, sign } from 'node:crypto'
import fs from 'node:fs'
import type { IncomingMessage } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Harness } from '@earendil-works/pi-durable'
import type { ExecutionEnv, ShellExecOptions } from '@earendil-works/pi-durable/env'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createCfAccessVerifier } from '../daemon/cfAccess'
import { sanitizeCfSubject } from '../daemon/cfAccessConfig'
import { readSandboxFailClosed } from '../daemon/envVars'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { defineRpcMethod } from '../daemon/rpc/types'
import { getOrCreateBashRunner } from '../server/pi/durable/bashRunnerFactory'
import type { MultiHarnessEnvController } from '../server/pi/durable/multiHarnessEnv'
import { createSandboxedExecutionEnv } from '../server/pi/durable/sandboxedEnv'
import { RemoteAuth } from '../server/remote/auth'
import { RemoteDeviceStore } from '../server/remote/devices'
import { startRemoteServer } from '../server/remote/server'
import { openUnifiedDatabase } from '../server/services/unifiedDb'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeFakeExecutionEnv(
  cwd: string,
  calls: Array<{ cmd: string | readonly string[]; opts?: ShellExecOptions }>
): ExecutionEnv {
  const unused = async () => {
    throw new Error('unused in test')
  }
  return {
    id: 'fake',
    cwd,
    absolutePath: unused,
    joinPath: unused,
    readTextFile: unused,
    openTextLineReader: unused,
    readTextLines: unused,
    readBinaryFile: unused,
    openBinaryReader: unused,
    writeFile: unused,
    appendFile: unused,
    truncateFile: unused,
    flushFile: unused,
    flushDir: unused,
    renameFile: unused,
    fileInfo: unused,
    listDir: unused,
    openDirReader: unused,
    watch: unused,
    canonicalPath: unused,
    exists: unused,
    createDir: unused,
    remove: unused,
    createTempDir: unused,
    createTempFile: unused,
    cleanup: async () => {},
    exec: async (cmd, opts) => {
      calls.push({ cmd, opts })
      return { ok: true, value: { exitCode: 0 } }
    },
  }
}

describe('v0.12.1 Coca hardening (fail-closed, executeBash, CF Access sub)', () => {
  it('honors Linux bwrap fail-closed opt-in via COCA_SANDBOX_FAIL_CLOSED only', async () => {
    expect(readSandboxFailClosed({})).toBe(false)
    expect(readSandboxFailClosed({ COCA_SANDBOX_FAIL_CLOSED: '1' })).toBe(true)
    expect(
      readSandboxFailClosed({ COCA_SANDBOX_FAIL_CLOSED: '', OPENPI_SANDBOX_FAIL_CLOSED: 'true' })
    ).toBe(false)
    expect(
      readSandboxFailClosed({ COCA_SANDBOX_FAIL_CLOSED: '0', OPENPI_SANDBOX_FAIL_CLOSED: '1' })
    ).toBe(false)

    const ws = makeTempDir('coca-fc-')
    const calls: Array<{ cmd: string | readonly string[]; opts?: ShellExecOptions }> = []
    const inactiveProbe = () => ({
      active: false,
      backend: 'linux-bwrap' as const,
      scope: 'none' as const,
      reason: 'userns blocked',
    })
    const openEnv = createSandboxedExecutionEnv(makeFakeExecutionEnv(ws, calls), {
      workspacePath: ws,
      platform: 'linux',
      probe: inactiveProbe,
      failClosed: false,
    })
    expect((await openEnv.exec('echo hi', undefined, BACKGROUND_CONTEXT)).ok).toBe(true)
    expect(calls).toHaveLength(1)

    const closedEnv = createSandboxedExecutionEnv(makeFakeExecutionEnv(ws, calls), {
      workspacePath: ws,
      platform: 'linux',
      probe: inactiveProbe,
      failClosed: true,
    })
    expect((await closedEnv.exec('echo hi', undefined, BACKGROUND_CONTEXT)).ok).toBe(false)
    expect(calls).toHaveLength(1)
  })

  it('overrides inherited read-only cache vars with writable sandbox cache dirs', async () => {
    const ws = makeTempDir('coca-cache-env-')
    const sbTmp = makeTempDir('coca-cache-tmp-')
    const fakeBwrap = path.join(sbTmp, 'fake-bwrap')
    fs.writeFileSync(fakeBwrap, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const calls: Array<{ cmd: string | readonly string[]; opts?: ShellExecOptions }> = []
    const env = createSandboxedExecutionEnv(makeFakeExecutionEnv(ws, calls), {
      workspacePath: ws,
      baseTmpDir: sbTmp,
      platform: 'linux',
      bwrapPath: fakeBwrap,
      probe: () => ({ active: true, backend: 'linux-bwrap', scope: 'filesystem' }),
    })
    const roCaches = {
      UV_CACHE_DIR: '/host/ro/uv',
      npm_config_cache: '/host/ro/npm',
      GOCACHE: '/host/ro/go',
      PIP_CACHE_DIR: '/host/ro/pip',
      XDG_CACHE_HOME: '/host/ro/xdg',
    }
    const execEnv = { ...roCaches, CUSTOM_KEEP: 'ok' }
    expect((await env.exec('true', { env: execEnv }, BACKGROUND_CONTEXT)).ok).toBe(true)
    const sent = calls[0]?.opts?.env
    expect(sent?.CUSTOM_KEEP).toBe('ok')
    expect(sent?.TMPDIR).toBeDefined()
    for (const k of Object.keys(roCaches)) {
      expect(sent?.[k]).toContain(sent?.TMPDIR ?? 'missing')
      expect(sent?.[k]).not.toContain('/host/ro')
    }
  })

  it('scrubs env and re-resolves readOnlyWorkspace across plan->execute on cached executeBash runner', async () => {
    const ws = makeTempDir('coca-bash-iso-')
    const prevKey = process.env.COCA_CANARY_KEY
    process.env.COCA_CANARY_KEY = 'must-not-leak'
    try {
      let phase: 'plan' | 'execute' = 'plan'
      const seen: Array<{ readOnly: boolean | undefined; opts?: ShellExecOptions }> = []
      // SAFETY: test exercises only `ensureState`, `stateOf`, `manager.envForLocal`, and `resolveExecutionEnvForConversation`.
      const envController = {
        ensureState: async () => ({ kind: 'local' as const }),
        stateOf: () => ({ kind: 'local' as const }),
        manager: { envForLocal: () => makeFakeExecutionEnv(ws, []) },
        resolveExecutionEnvForConversation: async (
          _convId: number,
          _cwd: string,
          opts?: { readonly readOnlyWorkspace?: boolean }
        ) => ({
          ...makeFakeExecutionEnv(ws, []),
          exec: async (_cmd: string | readonly string[], execOpts?: ShellExecOptions) => {
            seen.push({ readOnly: opts?.readOnlyWorkspace, opts: execOpts })
            return { ok: true as const, value: { exitCode: 0 } }
          },
        }),
      } as unknown as MultiHarnessEnvController
      // SAFETY: test exercises only `snapshot`.
      const fakeHarness = {
        snapshot: async (doc: { definition: { kind: string } }) =>
          doc.definition.kind === 'coca.orchestrator.state'
            ? {
                enabled: true,
                phase,
                planner: { provider: 'a', modelId: 'p', thinkingLevel: 'high' },
                executor: { provider: 'a', modelId: 'e', thinkingLevel: 'medium' },
              }
            : undefined,
      } as unknown as Harness
      const runners = new Map()
      const runner = await getOrCreateBashRunner({
        conversationId: 1,
        cwd: ws,
        envController,
        bashRunners: runners,
        getHarness: () => fakeHarness,
        resolveOwnerRootId: async () => undefined,
        ctx: BACKGROUND_CONTEXT,
      })
      await runner.run('echo plan', ws)
      phase = 'execute'
      await runner.run('echo exec', ws)
      expect(seen.map((s) => s.readOnly)).toEqual([true, false])
      expect(seen[0]?.opts?.inheritEnv).toBe(false)
      expect(seen[0]?.opts?.env?.COCA_CANARY_KEY).toBeUndefined()
    } finally {
      if (prevKey === undefined) delete process.env.COCA_CANARY_KEY
      else process.env.COCA_CANARY_KEY = prevKey
    }
  })

  it('allows empty/long CF Access sub, strips C1/whitespace, and threads cf_sub= through HTTP RPC audit', async () => {
    expect(sanitizeCfSubject('a\u009b\r\n b\t')).toBe('ab')
    expect(sanitizeCfSubject('  ')).toBeUndefined()
    expect(sanitizeCfSubject('x'.repeat(300))?.length).toBe(256)

    const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const pubJwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' }
    const verifier = createCfAccessVerifier(
      { team: 'example', aud: 'aud-1' },
      {
        fetchImpl: vi.fn(
          async () =>
            new Response(JSON.stringify({ keys: [pubJwk] }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
        ) as typeof fetch,
      }
    )
    const signJwt = (sub: string | undefined) => {
      const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url')
      const head = b64({ alg: 'RS256', kid: 'k1' })
      const claims: Record<string, unknown> = {
        iss: verifier.issuer,
        aud: 'aud-1',
        exp: Math.floor(Date.now() / 1000) + 300,
        email: 'private@example.com',
      }
      if (sub !== undefined) claims.sub = sub
      const body = b64(claims)
      const sig = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), keys.privateKey).toString(
        'base64url'
      )
      return `${head}.${body}.${sig}`
    }
    const reqFor = (jwt: string) =>
      ({ headers: { 'cf-access-jwt-assertion': jwt } }) as unknown as IncomingMessage
    expect(await verifier.verifyRequest(reqFor(signJwt('')))).toEqual({ ok: true })
    expect(await verifier.verifyRequest(reqFor(signJwt('z'.repeat(300))))).toEqual({
      ok: true,
      subject: 'z'.repeat(256),
    })

    const dir = makeTempDir('coca-cf-http-')
    const db = await openUnifiedDatabase(path.join(dir, 'coca.sqlite'))
    const devices = await RemoteDeviceStore.open(db.db)
    const auth = new RemoteAuth(devices)
    const pair = auth.beginPairing()
    const paired = await auth.pair(pair.code, 'test-device', '127.0.0.1')
    if (!paired.ok) throw new Error('pair failed')
    const auditLines: string[] = []
    const rpc = createRpcDispatcher({
      methods: new Map([
        [
          'demo.mutate',
          defineRpcMethod({
            access: 'mutate',
            maxBodyBytes: 1024,
            schema: z.object({}),
            handler: () => ({ ok: true }),
          }),
        ],
      ]),
      isControlEnabled: () => true,
      resolveDeviceRole: (id) => auth.getDeviceRole(id),
      onAudit: (line) => auditLines.push(line),
    })
    const server = await startRemoteServer({ auth, handlers: {}, port: 0, cfAccess: verifier, rpc })
    try {
      const jwt = signJwt('sub\r\n\u009b one')
      const res = await fetch(`http://127.0.0.1:${server.port}/api/rpc/demo.mutate`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${paired.deviceToken}`,
          origin: `http://127.0.0.1:${server.port}`,
          'content-type': 'application/json',
          'cf-access-jwt-assertion': jwt,
        },
        body: '{}',
      })
      expect(res.status).toBe(200)
      expect(auditLines).toEqual([
        `[openpi:daemon:rpc] demo.mutate from device #${paired.device.id} cf_sub=subone`,
      ])
      expect(auditLines[0]).not.toContain('private@example.com')
      expect(auditLines[0]).not.toContain(jwt)
    } finally {
      await server.stop()
      await db.close()
    }
  })
})
