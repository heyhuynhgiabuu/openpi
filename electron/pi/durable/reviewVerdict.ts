import type { JsonObject } from '@earendil-works/pi-durable'
import { z } from 'zod'
import type { ExtensionUiResponse } from '../../../src/lib/extensionUiTypes'

export type ReviewDecision = { block: string } | { arguments: JsonObject } | undefined

const editArgsSchema = z.object({
  path: z.string(),
  edits: z.array(z.object({ oldText: z.string(), newText: z.string() })),
})

/** A refusal the model reads as a tool result, so it learns why rather than seeing a failure. */
export function reviewDenial(shownPath: string, reason: string): { block: string } {
  return {
    block: `Blocked by the OpenPi pre-apply review of ${shownPath}: ${reason}. The change was not applied. Do not retry it unchanged without addressing this.`,
  }
}

/** Reads an answer for `edit`: supports full approval or partial hunk rewriting via `{ arguments }`. */
export function editVerdict(
  shownPath: string,
  answer: ExtensionUiResponse,
  hunkCount: number,
  rawArgs: unknown
): ReviewDecision {
  if (answer.cancelled === true || answer.approved === undefined)
    return reviewDenial(shownPath, 'the review was not answered')
  if (answer.approved.length === 0) return reviewDenial(shownPath, 'the user denied the change')

  const uniqueSorted = [...new Set(answer.approved)].sort((a, b) => a - b)
  const validIndices = uniqueSorted.every(
    (index) => Number.isInteger(index) && index >= 0 && index < hunkCount
  )
  if (!validIndices) return reviewDenial(shownPath, 'the review returned invalid hunk indexes')
  if (uniqueSorted.length === hunkCount) return undefined

  const parsed = editArgsSchema.safeParse(rawArgs)
  if (!parsed.success || parsed.data.edits.length !== hunkCount) {
    return reviewDenial(shownPath, 'partial approval is unavailable for this edit payload')
  }
  const keptEdits = uniqueSorted.map((index) => parsed.data.edits[index])
  const rewritten: JsonObject = { path: parsed.data.path, edits: keptEdits }
  return { arguments: rewritten }
}

/** Reads an answer for `write` as approve-or-refuse (whole-file writes are all or nothing). */
export function writeVerdict(
  shownPath: string,
  answer: ExtensionUiResponse,
  hunkCount: number
): { block: string } | undefined {
  if (answer.cancelled === true || answer.approved === undefined)
    return reviewDenial(shownPath, 'the review was not answered')
  if (answer.approved.length === 0) return reviewDenial(shownPath, 'the user denied the change')
  const unique = [...new Set(answer.approved)]
  const validIndices = unique.every(
    (index) => Number.isInteger(index) && index >= 0 && index < hunkCount
  )
  if (!validIndices) return reviewDenial(shownPath, 'the review returned invalid hunk indexes')
  if (unique.length < hunkCount)
    return reviewDenial(
      shownPath,
      'the user approved only some of the changes, and whole-file writes apply all or none'
    )
  return undefined
}

/** Reads a yes/no answer: only an explicit `true` approves; cancellation wins. */
export function confirmVerdict(
  shownPath: string,
  answer: ExtensionUiResponse
): { block: string } | undefined {
  if (answer.cancelled === true) return reviewDenial(shownPath, 'the review was not answered')
  if (answer.confirmed === true) return undefined
  return reviewDenial(shownPath, 'the user denied this change')
}
