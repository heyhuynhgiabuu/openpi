import {
  defineExtension,
  defineTool,
  type Extension,
  type ToolRegistration,
} from '@earendil-works/pi-durable'
import { arr, bool, obj, opt, str } from '@earendil-works/pi-schema'
import {
  ASK_QUESTION_MAX_OPTIONS,
  ASK_QUESTION_MAX_QUESTIONS,
  ASK_QUESTION_MIN_OPTIONS,
  formatAskQuestionAnswersText,
  parseAskQuestionResponse,
  summarizeAskQuestionResult,
  type AskQuestionItem,
} from '../../../src/lib/askQuestionTypes'
import type { ExtensionUiRequest } from '../../../src/lib/extensionUiTypes'
import { ConversationPolicyDoc } from './policyDoc'
import type { DurableUiGateHookBridge } from './uiGate'

/**
 * First-party `openpi.ask` durable extension (docs/decisions/2026-12-18-ask-question.md):
 * Exposes `ask_question` for root conversations, parking durably via `ToolPark` +
 * `PendingUiGatesDoc` so pending clarifying questions survive reloads and app restarts.
 */

export const ASK_EXTENSION_NAME = 'openpi.ask'
export const ASK_QUESTION_TOOL = 'ask_question'

const askQuestionParams = obj({
  questions: arr(
    obj({
      question: str({
        description:
          'Concise question text (omit "select all that apply"; the UI indicates multi-select).',
        minLength: 1,
      }),
      options: arr(str({ minLength: 1 }), {
        description:
          '2 to 6 unnumbered choices without an "Other" option (the UI adds numbering and an inline Other input). Put a recommended choice first prefixed with "(Recommended)".',
        minItems: ASK_QUESTION_MIN_OPTIONS,
        maxItems: ASK_QUESTION_MAX_OPTIONS,
      }),
      is_multi_select: opt(
        bool({ description: 'Whether the user may select multiple options (default false).' })
      ),
    }),
    {
      description: '1 to 5 multiple-choice questions to ask the user.',
      minItems: 1,
      maxItems: ASK_QUESTION_MAX_QUESTIONS,
    }
  ),
})

interface RawQuestionInput {
  readonly question: string
  readonly options: readonly string[]
  readonly is_multi_select?: boolean
}

function normalizeQuestions(raw: readonly RawQuestionInput[]): AskQuestionItem[] | null {
  if (raw.length === 0 || raw.length > ASK_QUESTION_MAX_QUESTIONS) return null
  const out: AskQuestionItem[] = []
  for (const item of raw) {
    const question = item.question.trim().slice(0, 2_000)
    const options = item.options
      .map((opt) => opt.trim().slice(0, 500))
      .filter((opt) => opt.length > 0)
      .slice(0, ASK_QUESTION_MAX_OPTIONS)
    if (!question || options.length < ASK_QUESTION_MIN_OPTIONS) return null
    const entry: AskQuestionItem = { question, options }
    if (item.is_multi_select === true) entry.isMultiSelect = true
    out.push(entry)
  }
  return out
}

export function createAskQuestionExtension(
  durableGate: DurableUiGateHookBridge
): Extension<ToolRegistration> {
  const askTool = defineTool({
    name: ASK_QUESTION_TOOL,
    description:
      'Ask the user one or more structured multiple-choice questions to clarify requirements or design decisions, and wait for their answers. Do not use for trivial yes/no questions; ask those in plain text.',
    parameters: askQuestionParams,
    callers: ['model'],
    executionMode: 'sequential',
    replay: 'safe',
    execute: async (args, api, context) => {
      const policySnap = await api.snapshot(ConversationPolicyDoc, api.conversationId, context)
      if (policySnap?.rootConversationId !== undefined) {
        return {
          output: [
            {
              type: 'text',
              text: 'ask_question is only available in root conversations; return your question or blocker to the parent agent instead.',
            },
          ],
          isError: true,
        }
      }

      const questions = normalizeQuestions(args.questions)
      if (!questions) {
        return {
          output: [
            {
              type: 'text',
              text: 'Invalid ask_question arguments: provide 1 to 5 non-empty questions with 2 to 6 non-empty options each.',
            },
          ],
          isError: true,
        }
      }

      const signalKey = `ask:${api.callId}`
      const answer = await durableGate.readDecision(api, signalKey, context)
      if (answer === undefined) {
        const request: ExtensionUiRequest = {
          id: '',
          method: 'ask_question',
          title: questions[0].question.slice(0, 120),
          questions,
          context: { conversationId: Number(api.conversationId) },
        }
        const parked = await durableGate.park(
          {
            taskId: api.taskId,
            conversationId: api.conversationId,
            signalKey,
            request,
          },
          context
        )
        return { kind: 'sleep', signals: parked.sleep.signals }
      }

      if (answer.cancelled === true) {
        const summary = summarizeAskQuestionResult(questions, null, true)
        return {
          output: [{ type: 'text', text: 'User dismissed the question without answering.' }],
          details: { questionCount: questions.length, dismissed: true, summary },
        }
      }

      const parsed = parseAskQuestionResponse(answer.value)
      if (!parsed) {
        const summary = summarizeAskQuestionResult(questions, null, true)
        return {
          output: [
            { type: 'text', text: 'User submitted an empty or invalid response to the question.' },
          ],
          details: { questionCount: questions.length, dismissed: true, summary },
        }
      }

      const text = formatAskQuestionAnswersText(questions, parsed)
      const summary = summarizeAskQuestionResult(questions, parsed, false)
      return {
        output: [{ type: 'text', text }],
        details: { questionCount: questions.length, dismissed: false, summary },
      }
    },
  })

  return defineExtension({
    name: ASK_EXTENSION_NAME,
    tools: [askTool],
  })
}
