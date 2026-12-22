/**
 * remoteAskQuestionHttp.test.ts — HTTP end-to-end tests for bridging
 * `openpi.ask` (`ask_question`) gates over `/api/gates/:id/{approve,deny}`.
 */
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  encodeAskQuestionResponse,
  remoteAskQuestionPayloadSchema,
} from '../src/lib/askQuestionTypes'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../src/lib/extensionUiTypes'
import { clearPending, resolveFromRenderer } from '../electron/remote/extensionUiBridge'
import { RemoteServerHarness } from './helpers/remoteServerHarness'
import type { SessionIndexStore } from '../electron/session/sessionIndex'

const sessionAuth = {
  getAgentDir: () => '/nonexistent-agent-dir',
  getSessionState: () => null,
  getSessionIndex: () => null,
  activeWorkspacePath: () => null,
}

const askRequest: ExtensionUiRequest = {
  id: 'gate:ask-1',
  method: 'ask_question',
  title: 'Which approach should we take?',
  questions: [
    {
      question: 'Which approach should we take?',
      options: ['(Recommended) Reuse routes', 'Add new endpoint'],
    },
    {
      question: 'Which platforms matter?',
      options: ['macOS', 'Linux', 'Windows'],
      isMultiSelect: true,
    },
  ],
}

interface PairedClient {
  setPort: (port: number) => void
  postGate: (id: string, action: 'approve' | 'deny', body: unknown) => Promise<Response>
  listGates: () => Promise<{
    gates: Array<{ id: string; kind: string; gateToken: string; payload: unknown }>
  }>
}

async function pairClient(host: RemoteServerHarness, name: string): Promise<PairedClient> {
  let base = `http://127.0.0.1:${(await host.enable()).port}`
  const { code } = host.beginPairing()
  const pairResponse = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ code, name }),
  })
  const token = ((await pairResponse.json()) as { deviceToken: string }).deviceToken
  const postGate = (id: string, action: 'approve' | 'deny', body: unknown) =>
    fetch(`${base}/api/gates/${id}/${action}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: base,
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    })
  const listGates = async () => {
    const res = await fetch(`${base}/api/gates`, { headers: { authorization: `Bearer ${token}` } })
    return (await res.json()) as {
      gates: Array<{ id: string; kind: string; gateToken: string; payload: unknown }>
    }
  }
  return {
    setPort: (port) => {
      base = `http://127.0.0.1:${port}`
    },
    postGate,
    listGates,
  }
}

describe('ask_question over HTTP', () => {
  let db: SqliteDatabase
  let host: RemoteServerHarness
  let client: PairedClient
  let audits: string[]

  beforeEach(async () => {
    audits = []
    db = await openNodeSqliteDatabase(':memory:')
    host = new RemoteServerHarness({
      sessionIndex: () => ({ database: db }) as SessionIndexStore,
      sessionAuth,
      port: 0,
      dispatchCommand: () => true,
      onAudit: (line) => audits.push(line),
    })
    client = await pairClient(host, 'phone')
  })

  afterEach(async () => {
    clearPending()
    await host.disable()
    await db.close()
  })

  it('serves ask_question as kind input, accepts raw options when control is off, and audits without content', async () => {
    const relays: ExtensionUiResponse[] = []
    expect(host.bridgeExtensionUi(askRequest, (resp) => relays.push(resp))).toBe(true)

    const { gates } = await client.listGates()
    const gate = gates[0]
    expect(gate?.kind).toBe('input')
    expect(remoteAskQuestionPayloadSchema.safeParse(gate?.payload).success).toBe(true)

    const expectStatus = async (action: 'approve' | 'deny', body: unknown, status: number) =>
      expect((await client.postGate(gate.id, action, body)).status).toBe(status)
    await expectStatus(
      'approve',
      {
        gateToken: gate.gateToken,
        answers: [{ questionIndex: 0, selected: ['(Recommended) Reuse routes'], extra: true }],
      },
      400
    )
    await expectStatus('approve', { gateToken: gate.gateToken, approvedIndexes: [0] }, 400)
    await expectStatus(
      'deny',
      { gateToken: gate.gateToken, answers: [{ questionIndex: 0, selected: [], skipped: true }] },
      400
    )
    await expectStatus('approve', { gateToken: 'wrong-token-value-1234', answers: [] }, 410)
    const blockedOther = await client.postGate(gate.id, 'approve', {
      gateToken: gate.gateToken,
      answers: [{ questionIndex: 0, selected: [], other: 'PRIVATE_OTHER_TEXT' }],
    })
    expect(blockedOther.status).toBe(403)
    expect((await blockedOther.json()) as { error: string }).toEqual({
      error: 'remote_control_disabled',
    })
    await expectStatus(
      'approve',
      {
        gateToken: gate.gateToken,
        answers: [{ questionIndex: 0, selected: [], other: 'x'.repeat(70_000) }],
      },
      413
    )

    const answers = [
      { questionIndex: 0, selected: ['(Recommended) Reuse routes'] },
      { questionIndex: 1, selected: [], skipped: true },
    ]
    const ok = await client.postGate(gate.id, 'approve', { gateToken: gate.gateToken, answers })
    expect(ok.status).toBe(200)
    await vi.waitFor(() =>
      expect(relays).toEqual([{ id: askRequest.id, value: encodeAskQuestionResponse({ answers }) }])
    )
    expect(audits).toEqual([
      expect.stringMatching(
        /^\[openpi:remote\] ask_question answered from device #\d+ \(answers=2, hasOther=false\)$/
      ),
    ])
    expect(audits.join(' ')).not.toContain('Reuse routes')
    expect(audits.join(' ')).not.toContain('PRIVATE_OTHER_TEXT')

    const replay = await client.postGate(gate.id, 'approve', {
      gateToken: gate.gateToken,
      answers: [],
    })
    expect(replay.status).toBe(409)
  })

  it('allows free-text other when controlEnabled=true and rejects answers on confirm gates', async () => {
    host.setControlEnabled(true)
    const relays: ExtensionUiResponse[] = []
    expect(host.bridgeExtensionUi(askRequest, (resp) => relays.push(resp))).toBe(true)
    expect(
      host.bridgeExtensionUi(
        { id: 'c1', method: 'confirm', title: 'Allow?', message: 'msg' },
        () => {}
      )
    ).toBe(true)

    const { gates } = await client.listGates()
    const askGate = gates.find((g) => g.kind === 'input')
    const confirmGate = gates.find((g) => g.kind === 'confirm')
    if (!askGate || !confirmGate) throw new Error('Expected both input and confirm gates')

    const wrongKind = await client.postGate(confirmGate.id, 'approve', {
      gateToken: confirmGate.gateToken,
      answers: [{ questionIndex: 0, selected: [], skipped: true }],
    })
    expect(wrongKind.status).toBe(400)

    const ok = await client.postGate(askGate.id, 'approve', {
      gateToken: askGate.gateToken,
      answers: [{ questionIndex: 0, selected: [], other: 'TOP_SECRET_OTHER' }],
    })
    expect(ok.status).toBe(200)
    await vi.waitFor(() =>
      expect(relays).toEqual([
        {
          id: askRequest.id,
          value: encodeAskQuestionResponse({
            answers: [{ questionIndex: 0, selected: [], other: 'TOP_SECRET_OTHER' }],
          }),
        },
      ])
    )
    expect(audits).toEqual([
      expect.stringMatching(
        /^\[openpi:remote\] ask_question answered from device #\d+ \(answers=1, hasOther=true\)$/
      ),
    ])
    expect(audits.join(' ')).not.toContain('TOP_SECRET_OTHER')
  })

  it('handles /deny cancellation, desktop-first 409, and disable/re-enable replay', async () => {
    const relays: ExtensionUiResponse[] = []
    expect(host.bridgeExtensionUi(askRequest, (resp) => relays.push(resp))).toBe(true)

    await host.disable()
    client.setPort((await host.enable()).port)
    expect(host.bridgeExtensionUi(askRequest, (resp) => relays.push(resp))).toBe(true)

    const { gates } = await client.listGates()
    const deny = await client.postGate(gates[0].id, 'deny', { gateToken: gates[0].gateToken })
    expect(deny.status).toBe(200)
    await vi.waitFor(() => expect(relays).toEqual([{ id: askRequest.id, cancelled: true }]))

    expect(host.bridgeExtensionUi({ ...askRequest, id: 'gate:ask-2' }, () => {})).toBe(true)
    const gate2 = (await client.listGates()).gates[0]
    expect(resolveFromRenderer({ id: 'gate:ask-2', cancelled: true })).toBe('relay')
    const late = await client.postGate(gate2.id, 'approve', {
      gateToken: gate2.gateToken,
      answers: [{ questionIndex: 0, selected: [], skipped: true }],
    })
    expect(late.status).toBe(409)

    expect(
      host.bridgeExtensionUi(
        { id: 'c-deny', method: 'confirm', title: 'Confirm?', message: 'msg' },
        () => {}
      )
    ).toBe(true)
    const confirmGate = (await client.listGates()).gates.find((g) => g.kind === 'confirm')
    if (!confirmGate) throw new Error('Expected confirm gate')
    const denyConfirmWithAnswers = await client.postGate(confirmGate.id, 'deny', {
      gateToken: confirmGate.gateToken,
      answers: [{ questionIndex: 0, selected: [], skipped: true }],
    })
    expect(denyConfirmWithAnswers.status).toBe(400)
  })

  it('returns 410 for expired gate with invalid answers and 403 when control is undefined', async () => {
    const nowSpy = vi.spyOn(Date, 'now')
    const baseNow = 1_700_000_000_000
    nowSpy.mockReturnValue(baseNow)
    const noControlHost = new RemoteServerHarness({
      sessionIndex: () => ({ database: db }) as SessionIndexStore,
      sessionAuth,
      port: 0,
    })
    try {
      const ncClient = await pairClient(noControlHost, 'phone2')
      expect(
        noControlHost.bridgeExtensionUi({ ...askRequest, id: 'vol-ask', timeout: 50 }, () => {})
      ).toBe(true)
      const volGate = (await ncClient.listGates()).gates[0]
      nowSpy.mockReturnValue(baseNow + 200)
      const expiredRes = await ncClient.postGate(volGate.id, 'approve', {
        gateToken: volGate.gateToken,
        answers: [],
      })
      expect(expiredRes.status).toBe(410)

      expect(noControlHost.bridgeExtensionUi({ ...askRequest, id: 'gate:ask-nc' }, () => {})).toBe(
        true
      )
      const ncGate = (await ncClient.listGates()).gates[0]
      const ncBlocked = await ncClient.postGate(ncGate.id, 'approve', {
        gateToken: ncGate.gateToken,
        answers: [{ questionIndex: 0, selected: [], other: 'blocked' }],
      })
      expect(ncBlocked.status).toBe(403)
    } finally {
      try {
        await noControlHost.disable()
      } finally {
        nowSpy.mockRestore()
      }
    }
  })
})
