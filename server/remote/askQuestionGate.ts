/**
 * remote/askQuestionGate — validation and normalization for remote `ask_question` gates.
 *
 * Keeps `remoteHost.ts`, `gates.ts`, and `extensionUiBridge.ts` under the 300-LOC cap
 * while enforcing strict option membership, single-select cardinality, skip exclusivity,
 * and the Phase 9.4 `controlEnabled` boundary for free-text `other` responses.
 */

import {
  remoteAskQuestionPayloadSchema,
  type AskQuestionAnswerItem,
  type AskQuestionItem,
  type AskQuestionResponsePayload,
  type RemoteAskQuestionPayload,
} from '../../src/lib/askQuestionTypes'

export type AskQuestionValidationResult =
  | { ok: true; payload: AskQuestionResponsePayload; hasOther: boolean }
  | { ok: false; status: number; error: string }

export function parseRemoteAskQuestionPayload(payload: unknown): RemoteAskQuestionPayload | null {
  const parsed = remoteAskQuestionPayloadSchema.safeParse(payload)
  return parsed.success ? parsed.data : null
}

function invalidAnswers(): AskQuestionValidationResult {
  return { ok: false, status: 400, error: 'invalid_answers' }
}

export function validateRemoteAskQuestionAnswers(
  questions: readonly AskQuestionItem[],
  answers: readonly AskQuestionAnswerItem[] | undefined,
  controlEnabled: boolean
): AskQuestionValidationResult {
  if (!answers || answers.length === 0) return invalidAnswers()

  const seenIndexes = new Set<number>()
  const normalized: AskQuestionAnswerItem[] = []
  let hasOther = false

  for (const item of answers) {
    if (
      !Number.isInteger(item.questionIndex) ||
      item.questionIndex < 0 ||
      item.questionIndex >= questions.length ||
      seenIndexes.has(item.questionIndex)
    ) {
      return invalidAnswers()
    }
    seenIndexes.add(item.questionIndex)

    const question = questions[item.questionIndex]
    const allowed = new Set(question.options)
    const seenChoices = new Set<string>()
    for (const choice of item.selected) {
      if (!allowed.has(choice) || seenChoices.has(choice)) return invalidAnswers()
      seenChoices.add(choice)
    }

    if (!question.isMultiSelect && item.selected.length > 1) return invalidAnswers()

    const other = item.other?.trim() ?? ''
    if (item.skipped === true) {
      if (item.selected.length > 0 || other.length > 0) return invalidAnswers()
    } else if (item.selected.length === 0 && other.length === 0) {
      return invalidAnswers()
    }

    if (other.length > 0) hasOther = true

    const entry: AskQuestionAnswerItem = {
      questionIndex: item.questionIndex,
      selected: [...item.selected],
    }
    if (other.length > 0) entry.other = other
    if (item.skipped === true) entry.skipped = true
    normalized.push(entry)
  }

  if (hasOther && !controlEnabled) {
    return { ok: false, status: 403, error: 'remote_control_disabled' }
  }

  normalized.sort((a, b) => a.questionIndex - b.questionIndex)
  return { ok: true, payload: { answers: normalized }, hasOther }
}
