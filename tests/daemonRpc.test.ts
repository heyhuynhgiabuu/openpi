import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WEB_UI_CSP } from '../daemon/webUi'
import { clearPending } from '../server/remote/extensionUiBridge'
import { sendRaw, setupRpcTestServer, type RpcTestContext } from './daemonRpcHarness'

const contexts: RpcTestContext[] = []

afterEach(async () => {
  clearPending()
  while (contexts.length > 0) await contexts.pop()?.cleanup()
})

describe('buildDaemonRpcDispatcher + startRemoteServer integration', () => {
  it('serves all webUi manifest routes including icons and keeps index.html CSP in sync', async () => {
    const ctx = await setupRpcTestServer({ withWebUi: true })
    contexts.push(ctx)
    const html = readFileSync(path.join(process.cwd(), 'index.html'), 'utf8')
    const metaCsp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1]
    expect(metaCsp).toBe(WEB_UI_CSP.replace("frame-ancestors 'none'; ", ''))
    for (const route of [
      '/',
      '/index.html',
      '/assets/app-123.js',
      '/favicon.ico',
      '/favicon.svg',
      '/apple-touch-icon.png',
      '/icon-192.png',
      '/icon-512.png',
      '/manifest.webmanifest',
    ]) {
      const resp = await sendRaw(ctx.server.port, 'GET', route, {})
      expect(resp.status).toBe(200)
      expect(resp.headers['content-security-policy']).toBe(WEB_UI_CSP)
      expect(resp.headers['x-content-type-options']).toBe('nosniff')
      if (route === '/favicon.svg') {
        expect(resp.headers['content-type']).toContain('image/svg+xml')
      }
      if (route.endsWith('.png')) {
        expect(resp.headers['content-type']).toBe('image/png')
      }
    }
    const js = await sendRaw(ctx.server.port, 'GET', '/assets/app-123.js', {})
    expect(js.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    const idx = await sendRaw(ctx.server.port, 'GET', '/index.html', {})
    expect(idx.headers['cache-control']).toBe('no-store')
  })

  it('returns 404 shell_not_built with no-store and nosniff when web UI is not built', async () => {
    const ctx = await setupRpcTestServer({})
    contexts.push(ctx)
    const resp = await sendRaw(ctx.server.port, 'GET', '/index.html', {})
    expect(resp.status).toBe(404)
    expect(JSON.parse(resp.text).error).toBe('shell_not_built')
    expect(resp.headers['cache-control']).toBe('no-store')
    expect(resp.headers['x-content-type-options']).toBe('nosniff')
  })

  it('enforces real auth, allowlist, controlEnabled, pref blocks, workspace/theme confinement, and static create errors', async () => {
    const ctx = await setupRpcTestServer({ withWebUi: true })
    contexts.push(ctx)
    const noAuth = { origin: ctx.origin, 'content-type': 'application/json' }
    const oversized = JSON.stringify({
      conversationId: 1,
      text: 'a'.repeat(100_000),
      requestId: 'r1',
    })

    expect(
      (await sendRaw(ctx.server.port, 'POST', '/api/rpc/sessions.prompt', noAuth, oversized)).status
    ).toBe(401)
    expect(
      (await sendRaw(ctx.server.port, 'POST', '/api/rpc/nope.method', ctx.headers, oversized))
        .status
    ).toBe(501)

    for (const mutateMethod of [
      'sessions.prompt',
      'prefs.set',
      'settings.save',
      'providers.setKey',
      'sessions.archive',
      'sessions.delete',
    ]) {
      const denied = await sendRaw(
        ctx.server.port,
        'POST',
        `/api/rpc/${mutateMethod}`,
        ctx.headers,
        oversized
      )
      expect(denied.status).toBe(403)
      expect(JSON.parse(denied.text).error).toBe('remote_control_disabled')
    }

    ctx.setControl(true)
    const promptOk = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/sessions.prompt',
      ctx.headers,
      oversized
    )
    expect(promptOk.status).toBe(200)
    expect(ctx.hostCalls.submit).toHaveBeenCalledTimes(1)

    for (const key of [
      'remote.enabled',
      'durable.authMigrated',
      'policy.sandbox_network_egress',
      'web.search.provider',
    ]) {
      const getDenied = await sendRaw(
        ctx.server.port,
        'POST',
        '/api/rpc/prefs.get',
        ctx.headers,
        JSON.stringify({ key })
      )
      const setDenied = await sendRaw(
        ctx.server.port,
        'POST',
        '/api/rpc/prefs.set',
        ctx.headers,
        JSON.stringify({ key, value: 'true' })
      )
      expect(getDenied.status).toBe(403)
      expect(setDenied.status).toBe(403)
      expect(JSON.parse(setDenied.text).error).toBe('forbidden_pref_key')
    }

    const prefOk = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/prefs.set',
      ctx.headers,
      JSON.stringify({ key: 'ui.sidebarWidth', value: '320' })
    )
    expect(prefOk.status).toBe(200)

    const outsideTrust = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/workspaces.getTrust',
      ctx.headers,
      JSON.stringify({ cwd: ctx.outsideDir })
    )
    expect(outsideTrust.status).toBe(403)

    const themeList = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/themes.list',
      ctx.headers,
      JSON.stringify({ cwd: ctx.wsDir })
    )
    expect(themeList.status).toBe(200)
    expect(JSON.parse(themeList.text).data).toEqual([])

    const themeTokens = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/themes.readTokens',
      ctx.headers,
      JSON.stringify({
        cwd: ctx.wsDir,
        filePath: path.join(ctx.wsDir, '.pi', 'themes', 'leak.json'),
      })
    )
    expect(themeTokens.status).toBe(200)
    expect(JSON.parse(themeTokens.text).data).toBeNull()

    const createErr = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/sessions.create',
      ctx.headers,
      JSON.stringify({ cwd: ctx.wsDir })
    )
    expect(createErr.status).toBe(400)
    expect(createErr.text).not.toContain('/secret/internal/path')
    expect(JSON.parse(createErr.text).message).toBe('Failed to create conversation')

    const projNoWs = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/settings.save',
      ctx.headers,
      JSON.stringify({ scope: 'project', settings: { theme: 'dark' } })
    )
    expect(projNoWs.status).toBe(400)
    const projUntrusted = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/settings.save',
      ctx.headers,
      JSON.stringify({ scope: 'project', settings: { theme: 'dark' }, cwd: ctx.wsDir })
    )
    expect(projUntrusted.status).toBe(403)
    const globalSave = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/settings.save',
      ctx.headers,
      JSON.stringify({ scope: 'global', settings: { theme: 'dark' } })
    )
    expect(globalSave.status).toBe(200)

    writeFileSync(
      path.join(ctx.agentDir, 'models.json'),
      JSON.stringify({
        extraTopLevel: true,
        providers: {
          broken: null,
          local: {
            name: 'Local',
            baseUrl: 'http://127.0.0.1:11434',
            models: [{ id: 'm1' }],
            customField: 'keep',
          },
        },
      })
    )
    const customList = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/providers.customList',
      ctx.headers,
      '{}'
    )
    expect(customList.status).toBe(200)
    expect(JSON.parse(customList.text).data).toEqual([
      {
        id: 'local',
        name: 'Local',
        baseUrl: 'http://127.0.0.1:11434',
        modelCount: 1,
        hasApiKey: false,
      },
    ])
    const removed = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/providers.removeCustom',
      ctx.headers,
      JSON.stringify({ id: 'broken' })
    )
    expect(removed.status).toBe(200)
    const rewritten = JSON.parse(readFileSync(path.join(ctx.agentDir, 'models.json'), 'utf8'))
    expect(rewritten.extraTopLevel).toBe(true)
    expect(rewritten.providers.local.customField).toBe('keep')
  })
})
