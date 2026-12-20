import { z } from 'zod'

export const ASK_QUESTION_MAX_QUESTIONS = 5
export const ASK_QUESTION_MIN_OPTIONS = 2
export const ASK_QUESTION_MAX_OPTIONS = 6
export const ASK_QUESTION_MAX_OTHER_CHARS = 4_000

export const askQuestionItemSchema = z.object({
  question: z.string().min(1).max(2_000),
  options: z
    .array(z.string().min(1).max(500))
    .min(ASK_QUESTION_MIN_OPTIONS)
    .max(ASK_QUESTION_MAX_OPTIONS),
  isMultiSelect: z.boolean().optional(),
})

export type AskQuestionItem = z.infer<typeof askQuestionItemSchema>

export const askQuestionAnswerItemSchema = z.object({
  questionIndex: z.number().int().nonnegative(),
  selected: z.array(z.string().max(500)).max(ASK_QUESTION_MAX_OPTIONS),
  other: z.string().max(ASK_QUESTION_MAX_OTHER_CHARS).optional(),
  skipped: z.boolean().optional(),
})

export type AskQuestionAnswerItem = z.infer<typeof askQuestionAnswerItemSchema>

export const askQuestionResponsePayloadSchema = z.object({
  answers: z.array(askQuestionAnswerItemSchema).max(ASK_QUESTION_MAX_QUESTIONS),
})

export type AskQuestionResponsePayload = z.infer<typeof askQuestionResponsePayloadSchema>

export const remoteAskQuestionPayloadSchema = z.object({
  kind: z.literal('ask_question'),
  questions: z.array(askQuestionItemSchema).min(1).max(ASK_QUESTION_MAX_QUESTIONS),
})

export type RemoteAskQuestionPayload = z.infer<typeof remoteAskQuestionPayloadSchema>

const RECOMMENDED_PREFIX_RE = /^\(recommended\)\s*/i

export interface ParsedAskOption {
  text: string
  recommended: boolean
}

export function parseAskOptionLabel(raw: string): ParsedAskOption {
  const trimmed = raw.trim()
  if (RECOMMENDED_PREFIX_RE.test(trimmed)) {
    const stripped = trimmed.replace(RECOMMENDED_PREFIX_RE, '').trim()
    return { text: stripped || trimmed, recommended: true }
  }
  return { text: trimmed, recommended: false }
}

export function encodeAskQuestionResponse(payload: AskQuestionResponsePayload): string {
  return JSON.stringify(askQuestionResponsePayloadSchema.parse(payload))
}

export function parseAskQuestionResponse(
  raw: string | undefined
): AskQuestionResponsePayload | null {
  if (!raw) return null
  try {
    const parsed = askQuestionResponsePayloadSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function formatSingleAnswer(answer: AskQuestionAnswerItem | undefined): string {
  if (!answer || answer.skipped === true) return '(Skipped)'
  const parts: string[] = []
  for (const choice of answer.selected) {
    const clean = choice.trim()
    if (clean) parts.push(clean)
  }
  const other = answer.other?.trim()
  if (other) parts.push(`Other: ${other}`)
  return parts.length > 0 ? parts.join('; ') : '(Skipped)'
}

export function formatAskQuestionAnswersText(
  questions: readonly AskQuestionItem[],
  payload: AskQuestionResponsePayload
): string {
  const byIndex = new Map<number, AskQuestionAnswerItem>()
  for (const item of payload.answers) byIndex.set(item.questionIndex, item)
  return questions
    .map((_, idx) => `A${idx + 1}: ${formatSingleAnswer(byIndex.get(idx))}`)
    .join('\n')
}

export function summarizeAskQuestionResult(
  questions: readonly AskQuestionItem[],
  payload: AskQuestionResponsePayload | null,
  dismissed: boolean
): string {
  const countLabel = questions.length === 1 ? '1 question' : `${questions.length} questions`
  if (dismissed || !payload) return `Dismissed ${countLabel}`
  const byIndex = new Map<number, AskQuestionAnswerItem>()
  for (const item of payload.answers) byIndex.set(item.questionIndex, item)
  const firstAnswer = formatSingleAnswer(byIndex.get(0))
  const short = firstAnswer.length > 64 ? `${firstAnswer.slice(0, 63)}…` : firstAnswer
  return questions.length === 1 ? short : `Answered ${countLabel} · ${short}`
}

export interface AskDraftAnswer {
  selected: string[]
  other: string
  skipped: boolean
}

export function createEmptyAskDraft(): AskDraftAnswer {
  return { selected: [], other: '', skipped: false }
}

export function hasAskDraftAnswer(draft: AskDraftAnswer): boolean {
  return draft.selected.length > 0 || draft.other.trim().length > 0
}

export function toAskAnswerItem(
  questionIndex: number,
  draft: AskDraftAnswer
): AskQuestionAnswerItem {
  if (draft.skipped && !hasAskDraftAnswer(draft)) {
    return { questionIndex, selected: [], skipped: true }
  }
  const other = draft.other.trim().slice(0, ASK_QUESTION_MAX_OTHER_CHARS)
  const item: AskQuestionAnswerItem = { questionIndex, selected: [...draft.selected] }
  if (other) item.other = other
  if (item.selected.length === 0 && !other) item.skipped = true
  return item
}
