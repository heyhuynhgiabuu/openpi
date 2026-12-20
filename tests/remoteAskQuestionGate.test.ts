/**
 * remoteAskQuestionGate.test.ts — unit tests for validating remote `ask_question`
 * answers and fail-closed bridge fallback.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../src/lib/extensionUiTypes'
import { validateRemoteAskQuestionAnswers } from '../electron/remote/askQuestionGate'
import { clearPending, interceptExtensionUi } from '../electron/remote/extensionUiBridge'
import { GateRegistry } from '../electron/remote/gates'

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
