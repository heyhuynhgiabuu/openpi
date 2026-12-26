import { afterEach, describe, expect, it } from 'vitest'
import { sendRaw, setupRpcTestServer, type RpcTestContext } from './daemonRpcHarness'

const contexts: RpcTestContext[] = []

afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()?.cleanup()
})

describe('typed policy preferences RPC', () => {
  it('keeps generic prefs.* blocked while exposing typed read/write gated by controlEnabled', async () => {
    const ctx = await setupRpcTestServer({})
    contexts.push(ctx)

    // Generic prefs.get/prefs.set remain fail-closed 403 forbidden_pref_key even when controlEnabled is true.
    ctx.setControl(true)
    for (const key of ['policy.sandbox_strict_home_reads', 'policy.sandbox_network_egress']) {
      const deniedGet = await sendRaw(
        ctx.server.port,
        'POST',
        '/api/rpc/prefs.get',
        ctx.headers,
        JSON.stringify({ key })
      )
      const deniedSet = await sendRaw(
        ctx.server.port,
        'POST',
        '/api/rpc/prefs.set',
        ctx.headers,
        JSON.stringify({ key, value: 'true' })
      )
      expect(deniedGet.status).toBe(403)
      expect(deniedSet.status).toBe(403)
      expect(JSON.parse(deniedSet.text).error).toBe('forbidden_pref_key')
    }

    // Default read works even when controlEnabled is false.
    ctx.setControl(false)
    const initial = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/permissions.getPolicyPreferences',
      ctx.headers,
      '{}'
    )
    expect(initial.status).toBe(200)
    expect(JSON.parse(initial.text).data).toEqual({
      preApplyReview: false,
      sandboxNetworkEgress: false,
      sandboxStrictHomeReads: true,
    })

    // Read-only paired devices cannot mutate policy preferences.
    const deniedMutate = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/permissions.setPolicyPreference',
      ctx.headers,
      JSON.stringify({ key: 'sandboxStrictHomeReads', value: false })
    )
    expect(deniedMutate.status).toBe(403)

    // Control-enabled paired devices can toggle the 3 allowlisted keys only (true -> false opt-out).
    ctx.setControl(true)
    const unknownKey = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/permissions.setPolicyPreference',
      ctx.headers,
      JSON.stringify({ key: 'sandboxSecretProxy', value: true })
    )
    expect(unknownKey.status).toBe(400)

    const updated = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/permissions.setPolicyPreference',
      ctx.headers,
      JSON.stringify({ key: 'sandboxStrictHomeReads', value: false })
    )
    expect(updated.status).toBe(200)
    expect(JSON.parse(updated.text).data).toEqual({
      preApplyReview: false,
      sandboxNetworkEgress: false,
      sandboxStrictHomeReads: false,
    })

    const reread = await sendRaw(
      ctx.server.port,
      'POST',
      '/api/rpc/permissions.getPolicyPreferences',
      ctx.headers,
      '{}'
    )
    expect(reread.status).toBe(200)
    expect(JSON.parse(reread.text).data.sandboxStrictHomeReads).toBe(false)
  })
})
