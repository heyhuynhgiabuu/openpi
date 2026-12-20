/**
 * remoteAskQuestionGate.test.ts — unit and HTTP end-to-end tests for bridging
 * `openpi.ask` (`ask_question`) gates to the Mobile PWA over existing gate routes.
 */
import type { SqliteDatabase } from '@earendil-works/chord/sqlite'
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  encodeAskQuestionResponse,
  remoteAskQuestionPayloadSchema,
} from '../src/lib/askQuestionTypes'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../src/lib/extensionUiTypes'
import { validateRemoteAskQuestionAnswers } from '../electron/remote/askQuestionGate'
import {
  clearPending,
  interceptExtensionUi,
  resolveFromRenderer,
} from '../electron/remote/extensionUiBridge'
import { GateRegistry } from '../electron/remote/gates'
import { RemoteHost } from '../electron/remote/remoteHost'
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

describe('validateRemoteAskQuestionAnswers', () => {
  const questions = askRequest.method === 'ask_question' ? askRequest.questions : []

  it('accepts valid raw options, multi-select, skip, and trims other when controlEnabled', () => {
    const result = validateRemoteAskQuestionAnswers(
      questions,
      [
        { questionIndex: 1, selected: ['macOS', 'Linux'] },
        { questionIndex: 0, selected: ['(Recommended) Reuse routes'], other: '  keep strict  ' },
      ],
      true
    )
    expect(result).toEqual({
      ok: true,
      hasOther: true,
      payload: {
        answers: [
          { questionIndex: 0, selected: ['(Recommended) Reuse routes'], other: 'keep strict' },
          { questionIndex: 1, selected: ['macOS', 'Linux'] },
        ],
      },
    })
  })

  it('rejects malformed, stripped, duplicate, over-cardinal, and contradictory answers', () => {
    const badCases = [
      [],
      [{ questionIndex: 0, selected: ['Reuse routes'] }],
      [{ questionIndex: 2, selected: ['macOS'] }],
      [
        { questionIndex: 0, selected: ['Add new endpoint'] },
        { questionIndex: 0, selected: ['(Recommended) Reuse routes'] },
      ],
      [{ questionIndex: 1, selected: ['macOS', 'macOS'] }],
      [{ questionIndex: 0, selected: ['(Recommended) Reuse routes', 'Add new endpoint'] }],
      [{ questionIndex: 0, selected: ['Add new endpoint'], skipped: true }],
      [{ questionIndex: 0, selected: [], other: 'note', skipped: true }],
      [{ questionIndex: 0, selected: [] }],
      [{ questionIndex: 0, selected: [], other: '   ' }],
    ]
    for (const answers of badCases) {
      expect(validateRemoteAskQuestionAnswers(questions, answers, true)).toEqual({
        ok: false,
        status: 400,
        error: 'invalid_answers',
      })
    }
  })

  it('gates non-empty trimmed other behind controlEnabled', () => {
    expect(
      validateRemoteAskQuestionAnswers(
        questions,
        [{ questionIndex: 0, selected: [], other: 'custom secret text' }],
        false
      )
    ).toEqual({ ok: false, status: 403, error: 'remote_control_disabled' })

    expect(
      validateRemoteAskQuestionAnswers(
        questions,
        [{ questionIndex: 0, selected: ['(Recommended) Reuse routes'], other: '   ' }],
        false
      )
    ).toMatchObject({ ok: true, hasOther: false })
  })
})

describe('fail-closed bridge fallback', () => {
  afterEach(() => {
    clearPending()
  })

  it('relays cancelled:true when approved without askAnswers', async () => {
    const registry = new GateRegistry()
    const relays: ExtensionUiResponse[] = []
    let openedId = ''
    let openedToken = ''

    expect(
      interceptExtensionUi({
        request: askRequest,
        openGate: (gate) => {
          const opened = registry.open({ kind: gate.kind ?? 'confirm', ...gate })
          openedId = opened.gate.id
          openedToken = opened.gateToken
          return opened
        },
        settle: (gate, approved) =>
          registry.settleLocally(gate.gate.id, { approved, via: 'desktop' }),
        withdraw: (gate) => registry.withdraw(gate.gate.id),
        relay: (response) => relays.push(response),
      })
    ).toBe(true)

    expect(registry.resolveRemotely(openedId, openedToken, { approved: true }).ok).toBe(true)
    await vi.waitFor(() => expect(relays).toEqual([{ id: askRequest.id, cancelled: true }]))
  })
})

describe('ask_question over HTTP', () => {
  let db: SqliteDatabase
  let host: RemoteHost
  let base = ''
  let token = ''
  let audits: string[]

  async function postGate(id: string, action: 'approve' | 'deny', body: unknown) {
    return fetch(`${base}/api/gates/${id}/${action}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: base,
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    })
  }

  async function listGates() {
    const res = await fetch(`${base}/api/gates`, {
      headers: { authorization: `Bearer ${token}` },
    })
    return (await res.json()) as {
      gates: Array<{ id: string; kind: string; gateToken: string; payload: unknown }>
    }
  }

  beforeEach(async () => {
    audits = []
    db = await openNodeSqliteDatabase(':memory:')
    host = new RemoteHost({
      sessionIndex: () => ({ database: db }) as SessionIndexStore,
      sessionAuth,
      port: 0,
      sendSidecar: () => true,
      onAudit: (line) => audits.push(line),
    })
    const { port } = await host.enable()
    base = `http://127.0.0.1:${port}`
    const { code } = host.beginPairing()
    const pairResponse = await fetch(`${base}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ code, name: 'phone' }),
    })
    token = ((await pairResponse.json()) as { deviceToken: string }).deviceToken
  })

  afterEach(async () => {
    clearPending()
    await host.disable()
    await db.close()
  })

  it('serves ask_question as kind input, accepts raw options when control is off, and audits without content', async () => {
    const relays: ExtensionUiResponse[] = []
    expect(host.bridgeExtensionUi(askRequest, (resp) => relays.push(resp))).toBe(true)

    const { gates } = await listGates()
    const gate = gates[0]
    expect(gate?.kind).toBe('input')
    expect(remoteAskQuestionPayloadSchema.safeParse(gate?.payload).success).toBe(true)

    // Unknown keys inside answers item → 400 and gate stays open.
    const extraKey = await postGate(gate.id, 'approve', {
      gateToken: gate.gateToken,
      answers: [{ questionIndex: 0, selected: ['(Recommended) Reuse routes'], extra: true }],
    })
    expect(extraKey.status).toBe(400)

    // Mismatched approvedIndexes on ask_question → 400 and gate stays open.
    const badIndexes = await postGate(gate.id, 'approve', {
      gateToken: gate.gateToken,
      approvedIndexes: [0],
    })
    expect(badIndexes.status).toBe(400)

    // Answers on /deny → 400 and gate stays open.
    const denyWithAnswers = await postGate(gate.id, 'deny', {
      gateToken: gate.gateToken,
      answers: [{ questionIndex: 0, selected: [], skipped: true }],
    })
    expect(denyWithAnswers.status).toBe(400)

    // Wrong token with invalid answers → 410 (never leaks 400/403).
    const badToken = await postGate(gate.id, 'approve', {
      gateToken: 'wrong-token-value-1234',
      answers: [],
    })
    expect(badToken.status).toBe(410)

    // Free-text `other` while controlEnabled=false → 403 and gate stays open.
    const blockedOther = await postGate(gate.id, 'approve', {
      gateToken: gate.gateToken,
      answers: [{ questionIndex: 0, selected: [], other: 'PRIVATE_OTHER_TEXT' }],
    })
    expect(blockedOther.status).toBe(403)
    expect((await blockedOther.json()) as { error: string }).toEqual({
      error: 'remote_control_disabled',
    })

    // Oversized UTF-8 body → 413 and gate stays open.
    const huge = await postGate(gate.id, 'approve', {
      gateToken: gate.gateToken,
      answers: [{ questionIndex: 0, selected: [], other: 'x'.repeat(70_000) }],
    })
    expect(huge.status).toBe(413)

    // Structured option + skip succeeds even with controlEnabled=false.
    const answers = [
      { questionIndex: 0, selected: ['(Recommended) Reuse routes'] },
      { questionIndex: 1, selected: [], skipped: true },
    ]
    const ok = await postGate(gate.id, 'approve', { gateToken: gate.gateToken, answers })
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

    // Replay with invalid answers returns 409 already_resolved, not 400.
    const replay = await postGate(gate.id, 'approve', { gateToken: gate.gateToken, answers: [] })
    expect(replay.status).toBe(409)
  })

  it('allows free-text other when controlEnabled=true and rejects answers on confirm gates', async () => {
    host.setControlEnabled(true)
    const relays: ExtensionUiResponse[] = []
    expect(host.bridgeExtensionUi(askRequest, (resp) => relays.push(resp))).toBe(true)

    const confirmReq: ExtensionUiRequest = {
      id: 'c1',
      method: 'confirm',
      title: 'Allow?',
      message: 'msg',
    }
    expect(host.bridgeExtensionUi(confirmReq, () => {})).toBe(true)

    const { gates } = await listGates()
    const askGate = gates.find((g) => g.kind === 'input')
    const confirmGate = gates.find((g) => g.kind === 'confirm')
    expect(askGate).toBeDefined()
    expect(confirmGate).toBeDefined()
    if (!askGate || !confirmGate) throw new Error('Expected both input and confirm gates')

    const wrongKind = await postGate(confirmGate.id, 'approve', {
      gateToken: confirmGate.gateToken,
      answers: [{ questionIndex: 0, selected: [], skipped: true }],
    })
    expect(wrongKind.status).toBe(400)

    const ok = await postGate(askGate.id, 'approve', {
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

    // Disable and re-enable clears durable pending map so replay succeeds fresh.
    await host.disable()
    const restarted = await host.enable()
    base = `http://127.0.0.1:${restarted.port}`
    expect(host.bridgeExtensionUi(askRequest, (resp) => relays.push(resp))).toBe(true)

    const { gates } = await listGates()
    const gate = gates[0]
    const deny = await postGate(gate.id, 'deny', { gateToken: gate.gateToken })
    expect(deny.status).toBe(200)
    await vi.waitFor(() => expect(relays).toEqual([{ id: askRequest.id, cancelled: true }]))

    // Desktop-first resolution settles remote gate → mobile gets 409.
    const ask2: ExtensionUiRequest = { ...askRequest, id: 'gate:ask-2' }
    expect(host.bridgeExtensionUi(ask2, () => {})).toBe(true)
    const after = await listGates()
    const gate2 = after.gates[0]
    expect(resolveFromRenderer({ id: 'gate:ask-2', cancelled: true })).toBe('relay')
    const late = await postGate(gate2.id, 'approve', {
      gateToken: gate2.gateToken,
      answers: [{ questionIndex: 0, selected: [], skipped: true }],
    })
    expect(late.status).toBe(409)

    // /deny with answers on a non-ask_question confirm gate returns 400.
    const confirmReq: ExtensionUiRequest = {
      id: 'c-deny',
      method: 'confirm',
      title: 'Confirm?',
      message: 'msg',
    }
    expect(host.bridgeExtensionUi(confirmReq, () => {})).toBe(true)
    const afterConfirm = await listGates()
    const confirmGate = afterConfirm.gates.find((g) => g.kind === 'confirm')
    if (!confirmGate) throw new Error('Expected confirm gate')
    const denyConfirmWithAnswers = await postGate(confirmGate.id, 'deny', {
      gateToken: confirmGate.gateToken,
      answers: [{ questionIndex: 0, selected: [], skipped: true }],
    })
    expect(denyConfirmWithAnswers.status).toBe(400)
  })

  it('returns 410 for expired gate with invalid answers and 403 when control is undefined', async () => {
    const nowSpy = vi.spyOn(Date, 'now')
    const baseNow = nowSpy.getMockImplementation() ? Date.now() : 1_700_000_000_000
    nowSpy.mockReturnValue(baseNow)
    try {
      const noControlHost = new RemoteHost({
        sessionIndex: () => ({ database: db }) as SessionIndexStore,
        sessionAuth,
        port: 0,
      })
      const { port } = await noControlHost.enable()
      const noControlBase = `http://127.0.0.1:${port}`
      try {
        const { code } = noControlHost.beginPairing()
        const pairRes = await fetch(`${noControlBase}/api/pair`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: noControlBase },
          body: JSON.stringify({ code, name: 'phone2' }),
        })
        const devToken = ((await pairRes.json()) as { deviceToken: string }).deviceToken

        // Volatile ask_question with short timeout expires → invalid answers return 410.
        expect(
          noControlHost.bridgeExtensionUi({ ...askRequest, id: 'vol-ask', timeout: 50 }, () => {})
        ).toBe(true)
        const listRes = await fetch(`${noControlBase}/api/gates`, {
          headers: { authorization: `Bearer ${devToken}` },
        })
        const volGate = (
          (await listRes.json()) as { gates: Array<{ id: string; gateToken: string }> }
        ).gates[0]
        nowSpy.mockReturnValue(baseNow + 200)
        const expiredRes = await fetch(`${noControlBase}/api/gates/${volGate.id}/approve`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: noControlBase,
            authorization: `Bearer ${devToken}`,
          },
          body: JSON.stringify({ gateToken: volGate.gateToken, answers: [] }),
        })
        expect(expiredRes.status).toBe(410)

        // With no sendSidecar/control wired, non-empty `other` fails closed with 403.
        expect(
          noControlHost.bridgeExtensionUi({ ...askRequest, id: 'gate:ask-nc' }, () => {})
        ).toBe(true)
        const ncList = await fetch(`${noControlBase}/api/gates`, {
          headers: { authorization: `Bearer ${devToken}` },
        })
        const ncGate = (
          (await ncList.json()) as { gates: Array<{ id: string; gateToken: string }> }
        ).gates[0]
        const ncBlocked = await fetch(`${noControlBase}/api/gates/${ncGate.id}/approve`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: noControlBase,
            authorization: `Bearer ${devToken}`,
          },
          body: JSON.stringify({
            gateToken: ncGate.gateToken,
            answers: [{ questionIndex: 0, selected: [], other: 'blocked' }],
          }),
        })
        expect(ncBlocked.status).toBe(403)
      } finally {
        await noControlHost.disable()
      }
    } finally {
      nowSpy.mockRestore()
    }
  })
})
