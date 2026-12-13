/**
 * Pre-apply review for the durable runtime (Phase 8 item 9 Slice B).
 * Fails closed on ask/teardown errors; `edit` supports partial hunk approval, `write` is all-or-nothing.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@earendil-works/chord/context'
import type {
  DocumentReader,
  JsonObject,
  ToolHookCall,
  ToolHooks,
} from '@earendil-works/pi-durable'
import { z } from 'zod'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../../../src/lib/extensionUiTypes'
import type { ReviewAsk } from './reviewAsk'
import { parseWorkspaceLocation } from '../../../src/lib/workspaceLocation'
import {
  asRecord,
  confirmMessage,
  diffParts,
  diffRegion,
  displayPath,
  editHunks,
  hunksSummary,
  previewForWrite,
  str,
  writeReviewParts,
} from './reviewPreview'

export interface RemoteReviewReadResult {
  exists: boolean
  content?: string
  unpreviewable?: boolean
}

export interface DurableReviewOptions {
  /** Mirrors `OPENPI_PREAPPLY_REVIEW=1`; off means this hook never asks. */
  enabled: boolean
  /** Optional live enabled predicate for multi-conversation hosts whose preference can toggle. */
  isEnabled?: () => boolean
  /**
   * Sends one request and settles with the user's answer. It takes the run's abort signal so a
   * Stop, a new session, reload or fork ends the wait instead of leaving the run blocked.
   */
  ask: ReviewAsk
  /** Captured at registration: a hook is given no cwd, so relative paths resolve against this. */
  workspacePath?: string | null
  /** Optional dynamic workspace resolver for a multi-conversation Harness. */
  resolveWorkspace?: (conversationId: number) => string | null
  /** Optional async context resolver (hydrates WorkspaceEnvDoc on restart recovery). */
  resolveReviewContext?: (
    conversationId: number,
    read: DocumentReader,
    context: Context
  ) => Promise<{ workspacePath: string | null; isRemote: boolean }>
  /** Optional async remote file reader (returns null for local conversations). */
  readRemoteFile?: (
    conversationId: number,
    filePath: string,
    signal?: AbortSignal
  ) => Promise<RemoteReviewReadResult | null>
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
    workspaceOverride?: string | null,
    conversationId?: number,
    isRemoteOverride?: boolean
  ): Promise<ReviewDecision>
}

export function reviewGate(options: DurableReviewOptions): ReviewGate {
  const reviewTools = options.reviewTools ?? DEFAULT_REVIEW_TOOLS
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  async function decide(
    call: ToolHookCall,
    signal?: AbortSignal,
    workspaceOverride?: string | null,
    conversationId?: number,
    isRemoteOverride?: boolean
  ): Promise<ReviewDecision> {
    const active = options.isEnabled ? options.isEnabled() : options.enabled
    if (!active) return undefined
    if (!reviewTools.includes(call.name)) return undefined
    const rawCwd = workspaceOverride ?? options.workspacePath ?? process.cwd()
    const loc = parseWorkspaceLocation(rawCwd)
    const isRemote = isRemoteOverride ?? loc.kind === 'remote'
    const cwd = loc.kind === 'remote' ? loc.remoteCwd : loc.path
    const input = asRecord(call.arguments)
    const ask = (request: ExtensionUiRequest, askSignal?: AbortSignal) =>
      options.ask(request, askSignal, conversationId)

    if (call.name === 'write') {
      const target = str(input.path)
      const nextContent = typeof input.content === 'string' ? input.content : null
      if (
        target &&
        nextContent !== null &&
        conversationId !== undefined &&
        options.readRemoteFile
      ) {
        const remote = await options.readRemoteFile(conversationId, target, signal)
        if (remote) {
          const shownPath = target
          if (remote.unpreviewable) {
            const answer = await ask(
              {
                id: randomUUID(),
                method: 'confirm',
                title: `Review before applying: ${shownPath}`,
                message: `Overwrite remote file ${shownPath} (current content not previewable).`,
                timeout: timeoutMs,
              },
              signal
            )
            return confirmVerdict(shownPath, answer)
          }
          const summary = remote.exists ? `Modify ${shownPath}` : `Create ${shownPath}`
          const beforeText = remote.exists ? (remote.content ?? '') : ''
          const { removed, added } = diffParts(beforeText, nextContent)
          const hunk = {
            diff: diffRegion(beforeText, nextContent),
            removed: removed.length,
            added: added.length,
          }
          const answer = await ask(
            {
              id: randomUUID(),
              method: 'preapply_review',
              title: `Review before applying: ${shownPath}`,
              review: { path: shownPath, summary, hunks: [hunk] },
              timeout: timeoutMs,
            },
            signal
          )
          return verdict(shownPath, answer, 1)
        }
      }
      if (isRemote) return undefined

      const parts = writeReviewParts(input, cwd)
      if (parts) {
        const answer = await ask(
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
      const answer = await ask(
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
    const answer = await ask(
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
    beforeTool: async (call, api, context) => {
      const convId = Number(api.conversationId)
      const resolved = options.resolveReviewContext
        ? await options.resolveReviewContext(convId, api, context)
        : {
            workspacePath: options.resolveWorkspace ? options.resolveWorkspace(convId) : undefined,
            isRemote: false,
          }
      return gate.decide(
        call,
        context.abortSignal,
        resolved.workspacePath ?? undefined,
        convId,
        resolved.isRemote
      )
    },
    afterTool: () => undefined,
  }
}
