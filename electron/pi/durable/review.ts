/**
 * Pre-apply review for the durable runtime (Phase 8 item 9 Slice B).
 *
 * The SDK path's gate is a Pi extension (`.pi/extensions/openpi-preapply-review/`) that fires on
 * `tool_call`. pi-durable has no extension host: its `Extension` is an in-memory code object and
 * `Registry.install` takes that object, so the gate file cannot be pointed at from there. The one
 * veto this runtime does offer is `ToolHooks.beforeTool`, whose result may be a Promise — which is
 * what lets a hook wait for a human before the tool runs.
 *
 * So the decision is reimplemented here, and the *preview* is not: `preview.ts` is pure (node:fs
 * and node:path only) and is imported from the extension so the two runtimes describe a change the
 * same way. That module is the single source of truth for what a hunk looks like; duplicating it
 * would be the obvious way for the runtimes to drift.
 *
 * Failure is closed, not open: if asking throws (the sidecar cannot reach the renderer, or the
 * pending entry is rejected on teardown) the hook throws too, and pi-durable blocks a tool call
 * whose hook throws. A gate that fails open would be worse than no gate, because the user believes
 * it is on.
 *
 * Scope:
 * - `edit` supports partial hunk approval by rewriting `call.arguments.edits` to the approved subset;
 *   `write` remains all-or-nothing;
 * - only `write`/`edit` are gated, matching the SDK gate: a `bash` command that writes a file is
 *   reviewed on neither runtime.
 */
import { randomUUID } from 'node:crypto'
import type { JsonObject, ToolHookCall, ToolHooks } from '@earendil-works/pi-durable'
import { z } from 'zod'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../../../src/lib/extensionUiTypes'
import {
  asRecord,
  confirmMessage,
  displayPath,
  editHunks,
  hunksSummary,
  previewForWrite,
  str,
  writeReviewParts,
} from '../../../.pi/extensions/openpi-preapply-review/preview'

export interface DurableReviewOptions {
  /** Mirrors `OPENPI_PREAPPLY_REVIEW=1`; off means this hook never asks. */
  enabled: boolean
  /** Optional live enabled predicate for multi-conversation hosts whose preference can toggle. */
  isEnabled?: () => boolean
  /**
   * Sends one request and settles with the user's answer. It takes the run's abort signal so a
   * Stop, a new session, reload or fork ends the wait instead of leaving the run blocked.
   */
  ask: (request: ExtensionUiRequest, signal?: AbortSignal) => Promise<ExtensionUiResponse>
  /** Captured at registration: a hook is given no cwd, so relative paths resolve against this. */
  workspacePath?: string | null
  /** Optional dynamic workspace resolver for a multi-conversation Harness. */
  resolveWorkspace?: (conversationId: number) => string | null
  /** Reviewing a diff takes longer than a yes/no glance; the SDK gate waits ten minutes too. */
  timeoutMs?: number
  /** Tools whose calls can change a file, and so are worth asking about. */
  reviewTools?: readonly string[]
}

const DEFAULT_REVIEW_TOOLS = ['write', 'edit']
const DEFAULT_TIMEOUT_MS = 600_000

/** A refusal the model reads as a tool result, so it learns why rather than seeing a failure. */
function denial(shownPath: string, reason: string): { block: string } {
  return {
    block: `Blocked by the OpenPi pre-apply review of ${shownPath}: ${reason}. The change was not applied. Do not retry it unchanged without addressing this.`,
  }
}

/**
 * The decision on its own. `beforeTool` also receives a `HookApi` and a `Context`, and this gate
 * reads only the context's abort signal. Keeping the decision separate is what lets it be tested
 * without fabricating SDK objects, and `reviewToolHooks` adapts it to the hook shape.
 */
export type ReviewDecision = { block: string } | { arguments: JsonObject } | undefined

export interface ReviewGate {
  decide(
    call: ToolHookCall,
    signal?: AbortSignal,
    workspaceOverride?: string | null
  ): Promise<ReviewDecision>
}

export function reviewGate(options: DurableReviewOptions): ReviewGate {
  const reviewTools = options.reviewTools ?? DEFAULT_REVIEW_TOOLS
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  async function decide(
    call: ToolHookCall,
    signal?: AbortSignal,
    workspaceOverride?: string | null
  ): Promise<ReviewDecision> {
    const active = options.isEnabled ? options.isEnabled() : options.enabled
    if (!active) return undefined
    if (!reviewTools.includes(call.name)) return undefined
    const cwd = workspaceOverride ?? options.workspacePath ?? process.cwd()
    const input = asRecord(call.arguments)

    if (call.name === 'write') {
      const parts = writeReviewParts(input, cwd)
      if (parts) {
        const answer = await options.ask(
          {
            id: randomUUID(),
            method: 'preapply_review',
            title: `Review before applying: ${parts.shownPath}`,
            review: { path: parts.shownPath, summary: parts.summary, hunks: parts.hunks },
            timeout: timeoutMs,
          },
          signal
        )
        return verdict(parts.shownPath, answer, parts.hunks.length)
      }

      // The hunk view returns nothing for an existing file it cannot read as text — binary, over the
      // read limit, unreadable — and for an empty create. Stepping aside there was a real hole: a
      // blind overwrite of a large file applied with no prompt at all. The SDK gate does not step
      // aside either; it falls back to a text confirm. So does this, using whatever description
      // exists, which reports "current content not previewable" rather than implying a safe create.
      const preview = previewForWrite(input, cwd)
      if (!preview) return undefined
      const answer = await options.ask(
        {
          id: randomUUID(),
          method: 'confirm',
          title: `Review before applying: ${preview.path}`,
          message: `${preview.summary}\n\n${confirmMessage(preview)}`,
          timeout: timeoutMs,
        },
        signal
      )
      return confirmVerdict(preview.path, answer)
    }

    const hunks = editHunks(input)
    const target = str(input.path)
    if (!hunks || !target) return undefined
    const shownPath = displayPath(cwd, target)
    const answer = await options.ask(
      {
        id: randomUUID(),
        method: 'preapply_review',
        title: `Review before applying: ${shownPath}`,
        review: { path: shownPath, summary: hunksSummary(hunks), hunks },
        timeout: timeoutMs,
      },
      signal
    )
    return editVerdict(shownPath, answer, hunks.length, call.arguments)
  }

  return { decide }
}

const editArgsSchema = z.object({
  path: z.string(),
  edits: z.array(z.object({ oldText: z.string(), newText: z.string() })),
})

/** Reads an answer for `edit`: supports full approval or partial hunk rewriting via `{ arguments }`. */
function editVerdict(
  shownPath: string,
  answer: ExtensionUiResponse,
  hunkCount: number,
  rawArgs: unknown
): ReviewDecision {
  if (answer.cancelled === true || answer.approved === undefined)
    return denial(shownPath, 'the review was not answered')
  if (answer.approved.length === 0) return denial(shownPath, 'the user denied the change')

  const uniqueSorted = [...new Set(answer.approved)].sort((a, b) => a - b)
  const validIndices = uniqueSorted.every(
    (index) => Number.isInteger(index) && index >= 0 && index < hunkCount
  )
  if (!validIndices) return denial(shownPath, 'the review returned invalid hunk indexes')
  if (uniqueSorted.length === hunkCount) return undefined

  const parsed = editArgsSchema.safeParse(rawArgs)
  if (!parsed.success || parsed.data.edits.length !== hunkCount) {
    return denial(shownPath, 'partial approval is unavailable for this edit payload')
  }
  const keptEdits = uniqueSorted.map((index) => parsed.data.edits[index])
  const rewritten: JsonObject = { path: parsed.data.path, edits: keptEdits }
  return { arguments: rewritten }
}

/** Reads an answer for `write` as approve-or-refuse (whole-file writes are all or nothing). */
function verdict(
  shownPath: string,
  answer: ExtensionUiResponse,
  hunkCount: number
): { block: string } | undefined {
  if (answer.cancelled === true || answer.approved === undefined)
    return denial(shownPath, 'the review was not answered')
  if (answer.approved.length === 0) return denial(shownPath, 'the user denied the change')
  if (answer.approved.length < hunkCount)
    return denial(
      shownPath,
      'the user approved only some of the changes, and whole-file writes apply all or none'
    )
  return undefined
}

/** Reads a yes/no answer: only an explicit `true` approves; cancellation wins. */
function confirmVerdict(
  shownPath: string,
  answer: ExtensionUiResponse
): { block: string } | undefined {
  if (answer.cancelled === true) return denial(shownPath, 'the review was not answered')
  if (answer.confirmed === true) return undefined
  return denial(shownPath, 'the user denied this change')
}

export function reviewToolHooks(options: DurableReviewOptions): ToolHooks {
  const gate = reviewGate(options)
  return {
    beforeTool: (call, api, context) => {
      const workspaceOverride = options.resolveWorkspace
        ? options.resolveWorkspace(Number(api.conversationId))
        : undefined
      return gate.decide(call, context.abortSignal, workspaceOverride)
    },
    afterTool: () => undefined,
  }
}
