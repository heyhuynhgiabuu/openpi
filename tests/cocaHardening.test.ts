import { generateKeyPairSync, sign } from 'node:crypto'
import fs from 'node:fs'
import type { IncomingMessage } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { ExecutionEnv, ShellExecOptions } from '@earendil-works/pi-durable/env'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createCfAccessVerifier } from '../daemon/cfAccess'
import { readSandboxFailClosed } from '../daemon/envVars'
import { createRpcDispatcher } from '../daemon/rpc/dispatcher'
import { defineRpcMethod } from '../daemon/rpc/types'
import { getOrCreateBashRunner } from '../server/pi/durable/bashRunnerFactory'
import { loadDurableMcpConfig } from '../server/pi/durable/mcpConfig'
import type { MultiHarnessEnvController } from '../server/pi/durable/multiHarnessEnv'
import { createSandboxedExecutionEnv } from '../server/pi/durable/sandboxedEnv'
import { wrapStdioMcpCommand } from '../server/services/mcpSandbox'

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

describe('v0.12.1 Coca security hardening', () => {
  it('validates stdio MCP sandbox flag and blocks project overrides from flipping it', () => {
    const dir = makeTempDir('coca-mcp-cfg-')
    const agentDir = path.join(dir, 'agent')
    const ws = path.join(dir, 'ws')
    fs.mkdirSync(agentDir, { recursive: true })
    fs.mkdirSync(path.join(ws, '.pi'), { recursive: true })
    fs.writeFileSync(
      path.join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          globalSrv: { command: 'node', args: ['srv.js'] },
          badFlag: { command: 'node', args: ['bad.js'], sandbox: 'nope' },
        },
      })
    )
    fs.writeFileSync(
      path.join(ws, '.pi', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          globalSrv: { sandbox: false },
        },
      })
    )
    const loaded = loadDurableMcpConfig({ agentDir, workspacePath: ws, projectTrusted: true })
    const globalSrv = loaded.servers.find((s) => s.name === 'globalSrv')
    expect(globalSrv && globalSrv.transport === 'stdio' ? globalSrv.sandbox : undefined).toBe(true)
    expect(loaded.servers.find((s) => s.name === 'badFlag')).toBeUndefined()
    expect(loaded.errors.some((e) => e.includes('invalid "sandbox"'))).toBe(true)
    expect(loaded.errors.some((e) => e.includes('cannot override "sandbox"'))).toBe(true)
  })

  it('wraps global stdio MCP servers (cwd=undefined) with non-root sandbox dir, scrubbed env, and preserved server.env', () => {
    const tmp = makeTempDir('coca-mcp-sbx-')
    const macWrapped = wrapStdioMcpCommand({
      name: 'docs',
      command: 'npx',
      args: ['-y', '@example/mcp'],
      cwd: undefined,
      processEnv: {
        PATH: '/usr/bin',
        COCA_MASTER_KEY: 'secret-master',
        OPENPI_TOKEN: 'secret-openpi',
        OPENAI_API_KEY: 'sk-leak',
      },
      serverEnv: { MCP_CUSTOM_TOKEN: 'keep-me' },
      sandboxEnabled: true,
      platform: 'darwin',
      baseTmpDir: tmp,
      probe: () => ({ active: true, backend: 'macos-seatbelt', scope: 'filesystem' }),
    })
    expect(macWrapped.sandboxed).toBe(true)
    expect(macWrapped.command).toBe('/usr/bin/sandbox-exec')
    expect(macWrapped.args[0]).toBe('-p')
    expect(macWrapped.args[1]).not.toContain('(allow file-write* (subpath "/")')
    expect(macWrapped.args[1]).toContain('coca-mcp-')
    expect(macWrapped.args.slice(-3)).toEqual(['npx', '-y', '@example/mcp'])
    expect(macWrapped.env.COCA_MASTER_KEY).toBeUndefined()
    expect(macWrapped.env.OPENPI_TOKEN).toBeUndefined()
    expect(macWrapped.env.OPENAI_API_KEY).toBeUndefined()
    expect(macWrapped.env.MCP_CUSTOM_TOKEN).toBe('keep-me')
    expect(macWrapped.env.npm_config_cache).toBeTruthy()
    expect(macWrapped.env.UV_CACHE_DIR).toBeTruthy()
    expect(macWrapped.env.TMPDIR).toBeTruthy()

    const fakeBwrap = path.join(tmp, 'bwrap')
    fs.writeFileSync(fakeBwrap, '#!/bin/sh\n', { mode: 0o755 })
    const linuxWrapped = wrapStdioMcpCommand({
      name: 'docs',
      command: 'uvx',
      args: ['mcp-server'],
      cwd: undefined,
      processEnv: { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'sk-ant' },
      serverEnv: { LOCAL_OPT: '1' },
      sandboxEnabled: true,
      platform: 'linux',
      bwrapPath: fakeBwrap,
      baseTmpDir: tmp,
      probe: () => ({ active: true, backend: 'linux-bwrap', scope: 'filesystem' }),
    })
    expect(linuxWrapped.sandboxed).toBe(true)
    expect(linuxWrapped.command).toBe(fakeBwrap)
    expect(linuxWrapped.args).toContain('--die-with-parent')
    expect(linuxWrapped.args.slice(-3)).toEqual(['--', 'uvx', 'mcp-server'])
    expect(linuxWrapped.env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(linuxWrapped.env.LOCAL_OPT).toBe('1')
  })

  it('honors Linux bwrap fail-closed opt-in flag without breaking default fail-open', async () => {
    expect(readSandboxFailClosed({})).toBe(false)
    expect(readSandboxFailClosed({ COCA_SANDBOX_FAIL_CLOSED: '1' })).toBe(true)
    expect(readSandboxFailClosed({ OPENPI_SANDBOX_FAIL_CLOSED: 'true' })).toBe(true)
    expect(readSandboxFailClosed({ COCA_SANDBOX_FAIL_CLOSED: '0' })).toBe(false)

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
    const denied = await closedEnv.exec('echo hi', undefined, BACKGROUND_CONTEXT)
    expect(denied.ok).toBe(false)
    expect(calls).toHaveLength(1)
  })

  it('scrubs env and isolates readOnlyWorkspace across conversations in executeBash runner', async () => {
    const ws = makeTempDir('coca-bash-iso-')
    const prevKey = process.env.COCA_CANARY_KEY
    const prevApi = process.env.MY_API_KEY
    process.env.COCA_CANARY_KEY = 'must-not-leak'
    process.env.MY_API_KEY = 'must-not-leak'
    try {
      const seen: Array<{
        convId: number
        readOnly: boolean | undefined
        opts?: ShellExecOptions
      }> = []
      const envController = {
        stateOf: () => ({ kind: 'local' as const }),
        resolveExecutionEnvForConversation: async (
          convId: number,
          _cwd: string,
          opts?: { readonly readOnlyWorkspace?: boolean }
        ) => {
          const calls: Array<{ cmd: string | readonly string[]; opts?: ShellExecOptions }> = []
          return {
            ...makeFakeExecutionEnv(ws, calls),
            exec: async (_cmd: string | readonly string[], execOpts?: ShellExecOptions) => {
              seen.push({ convId, readOnly: opts?.readOnlyWorkspace, opts: execOpts })
              return { ok: true as const, value: { exitCode: 0 } }
            },
          }
        },
      } as unknown as MultiHarnessEnvController
      const runners = new Map()
      const fakeHarness = (phase: 'plan' | 'execute') =>
        ({
          snapshot: async (doc: { definition: { kind: string } }) =>
            doc.definition.kind === 'openpi.orchestrator.state'
              ? {
                  enabled: true,
                  phase,
                  planner: { provider: 'a', modelId: 'p', thinkingLevel: 'high' },
                  executor: { provider: 'a', modelId: 'e', thinkingLevel: 'medium' },
                }
              : undefined,
        }) as unknown as Parameters<
          Parameters<typeof getOrCreateBashRunner>[0]['getHarness']
        > extends never
          ? never
          : ReturnType<Parameters<typeof getOrCreateBashRunner>[0]['getHarness']>

      const runnerA = await getOrCreateBashRunner({
        conversationId: 1,
        cwd: ws,
        envController,
        bashRunners: runners,
        getHarness: () => fakeHarness('plan'),
        resolveOwnerRootId: async () => undefined,
        ctx: BACKGROUND_CONTEXT,
      })
      const runnerB = await getOrCreateBashRunner({
        conversationId: 2,
        cwd: ws,
        envController,
        bashRunners: runners,
        getHarness: () => fakeHarness('execute'),
        resolveOwnerRootId: async () => undefined,
        ctx: BACKGROUND_CONTEXT,
      })
      expect(runnerA).not.toBe(runnerB)
      await runnerA.run('echo a', ws)
      await runnerB.run('echo b', ws)
      expect(seen[0]?.readOnly).toBe(true)
      expect(seen[1]?.readOnly).toBe(false)
      expect(seen[0]?.opts?.inheritEnv).toBe(false)
      expect(seen[0]?.opts?.env?.COCA_CANARY_KEY).toBeUndefined()
      expect(seen[0]?.opts?.env?.MY_API_KEY).toBeUndefined()
    } finally {
      if (prevKey === undefined) delete process.env.COCA_CANARY_KEY
      else process.env.COCA_CANARY_KEY = prevKey
      if (prevApi === undefined) delete process.env.MY_API_KEY
      else process.env.MY_API_KEY = prevApi
    }
  })

  it('extracts sanitized opaque CF Access sub for RPC audit logs without email or JWT', async () => {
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
    const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url')
    const head = b64({ alg: 'RS256', kid: 'k1' })
    const body = b64({
      iss: verifier.issuer,
      aud: 'aud-1',
      exp: Math.floor(Date.now() / 1000) + 300,
      sub: 'user-sub\r\n-clean',
      email: 'private@example.com',
    })
    const sig = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), keys.privateKey).toString(
      'base64url'
    )
    const jwt = `${head}.${body}.${sig}`
    const req = { headers: { 'cf-access-jwt-assertion': jwt } } as unknown as IncomingMessage
    expect(await verifier.verifyRequest(req)).toEqual({ ok: true, subject: 'user-sub-clean' })

    const auditLines: string[] = []
    const dispatcher = createRpcDispatcher({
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
      onAudit: (line) => auditLines.push(line),
    })
    await dispatcher.dispatch('demo.mutate', {}, { deviceId: 7, cfSubject: 'user-sub\n-clean' })
    expect(auditLines).toEqual([
      '[openpi:daemon:rpc] demo.mutate from device #7 cf_sub=user-sub-clean',
    ])
    expect(auditLines[0]).not.toContain('private@example.com')
    expect(auditLines[0]).not.toContain(jwt)
  })
})
