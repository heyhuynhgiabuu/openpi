/**
 * Pre-apply review for the durable runtime (Phase 8 item 9 Slice B).
 * Fails closed on ask/teardown errors; `edit` supports partial hunk approval, `write` is all-or-nothing.
 * Uses durable `parkAtGate` (`{ sleep: { signals } }`) when `durableGate` is wired.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@earendil-works/chord/context'
import type { DocumentReader, ToolHookCall, ToolHooks } from '@earendil-works/pi-durable'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../../../src/lib/extensionUiTypes'
import type { ReviewAsk } from './reviewAsk'
import type { DurableUiGateHookBridge, GateSleep } from './uiGate'
import { parseWorkspaceLocation } from '../../../src/lib/workspaceLocation'
import {
  confirmVerdict,
  editVerdict,
  reviewDenial,
  writeVerdict,
  type ReviewDecision,
} from './reviewVerdict'
export type { ReviewDecision }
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
  /** Optional durable `parkAtGate` bridge (`beforeTool` sleeps on signal; survives restarts). */
  durableGate?: DurableUiGateHookBridge
  /** Legacy in-memory ask transport (retained for unit tests & non-parked callers). */
  ask?: ReviewAsk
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
    signal?: AbortSignal,
    hookCtx?: Context
  ) => Promise<RemoteReviewReadResult | null>
  /** Reviewing a diff takes longer than a yes/no glance; the SDK gate waits ten minutes too. */
  timeoutMs?: number
  /** Tools whose calls can change a file, and so are worth asking about. */
  reviewTools?: readonly string[]
}

const DEFAULT_REVIEW_TOOLS = ['write', 'edit']
const DEFAULT_TIMEOUT_MS = 600_000

export interface ReviewGate {
  decide(
    call: ToolHookCall,
    signal?: AbortSignal,
    workspaceOverride?: string | null,
    conversationId?: number,
    isRemoteOverride?: boolean
  ): Promise<ReviewDecision>
}

interface PlannedReview {
  request: ExtensionUiRequest
  evaluate: (answer: ExtensionUiResponse) => ReviewDecision
}

export async function planReview(
  options: DurableReviewOptions,
  call: ToolHookCall,
  signal?: AbortSignal,
  workspaceOverride?: string | null,
  conversationId?: number,
  isRemoteOverride?: boolean,
  hookCtx?: Context
): Promise<PlannedReview | null> {
  const reviewTools = options.reviewTools ?? DEFAULT_REVIEW_TOOLS
  const timeout = options.durableGate ? undefined : (options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const active = options.isEnabled ? options.isEnabled() : options.enabled
  if (!active || !reviewTools.includes(call.name)) return null

  const rawCwd = workspaceOverride ?? options.workspacePath ?? process.cwd()
  const loc = parseWorkspaceLocation(rawCwd)
  const isRemote = isRemoteOverride ?? loc.kind === 'remote'
  const cwd = loc.kind === 'remote' ? loc.remoteCwd : loc.path
  const input = asRecord(call.arguments)

  if (call.name === 'write') {
    const target = str(input.path)
    const nextContent = typeof input.content === 'string' ? input.content : null
    if (target && nextContent !== null && conversationId !== undefined && options.readRemoteFile) {
      const remote = await options.readRemoteFile(conversationId, target, signal, hookCtx)
      if (remote) {
        const shownPath = target
        if (remote.unpreviewable) {
          const request: ExtensionUiRequest = {
            id: randomUUID(),
            method: 'confirm',
            title: `Review before applying: ${shownPath}`,
            message: `Overwrite remote file ${shownPath} (current content not previewable).`,
          }
          if (timeout !== undefined) request.timeout = timeout
          return {
            request,
            evaluate: (answer) => confirmVerdict(shownPath, answer),
          }
        }
        const summary = remote.exists ? `Modify ${shownPath}` : `Create ${shownPath}`
        const beforeText = remote.exists ? (remote.content ?? '') : ''
        const { removed, added } = diffParts(beforeText, nextContent)
        const hunk = {
          diff: diffRegion(beforeText, nextContent),
          removed: removed.length,
          added: added.length,
        }
        const request: ExtensionUiRequest = {
          id: randomUUID(),
          method: 'preapply_review',
          title: `Review before applying: ${shownPath}`,
          review: { path: shownPath, summary, hunks: [hunk] },
        }
        if (timeout !== undefined) request.timeout = timeout
        return {
          request,
          evaluate: (answer) => writeVerdict(shownPath, answer, 1),
        }
      }
    }
    if (isRemote) return null

    const parts = writeReviewParts(input, cwd)
    if (parts) {
      const request: ExtensionUiRequest = {
        id: randomUUID(),
        method: 'preapply_review',
        title: `Review before applying: ${parts.shownPath}`,
        review: { path: parts.shownPath, summary: parts.summary, hunks: parts.hunks },
      }
      if (timeout !== undefined) request.timeout = timeout
      return {
        request,
        evaluate: (answer) => writeVerdict(parts.shownPath, answer, parts.hunks.length),
      }
    }

    const preview = previewForWrite(input, cwd)
    if (!preview) return null
    const request: ExtensionUiRequest = {
      id: randomUUID(),
      method: 'confirm',
      title: `Review before applying: ${preview.path}`,
      message: `${preview.summary}\n\n${confirmMessage(preview)}`,
    }
    if (timeout !== undefined) request.timeout = timeout
    return {
      request,
      evaluate: (answer) => confirmVerdict(preview.path, answer),
    }
  }

  const hunks = editHunks(input)
  const target = str(input.path)
  if (!hunks || !target) return null
  const shownPath = displayPath(cwd, target)
  const request: ExtensionUiRequest = {
    id: randomUUID(),
    method: 'preapply_review',
    title: `Review before applying: ${shownPath}`,
    review: { path: shownPath, summary: hunksSummary(hunks), hunks },
  }
  if (timeout !== undefined) request.timeout = timeout
  return {
    request,
    evaluate: (answer) => editVerdict(shownPath, answer, hunks.length, call.arguments),
  }
}

export function reviewGate(options: DurableReviewOptions): ReviewGate {
  return {
    async decide(call, signal, workspaceOverride, conversationId, isRemoteOverride) {
      const planned = await planReview(
        options,
        call,
        signal,
        workspaceOverride,
        conversationId,
        isRemoteOverride
      )
      if (!planned) return undefined
      if (!options.ask) {
        return reviewDenial(planned.request.title, 'no review prompt transport is configured')
      }
      const answer = await options.ask(planned.request, signal, conversationId)
      return planned.evaluate(answer)
    },
  }
}

export function reviewToolHooks(options: DurableReviewOptions): ToolHooks {
  const gate = reviewGate(options)
  return {
    beforeTool: async (call, api, context): Promise<ReviewDecision | { sleep: GateSleep }> => {
      const convId = Number(api.conversationId)
      const resolved = options.resolveReviewContext
        ? await options.resolveReviewContext(convId, api, context)
        : {
            workspacePath: options.resolveWorkspace ? options.resolveWorkspace(convId) : undefined,
            isRemote: false,
          }
      if (options.durableGate) {
        const planned = await planReview(
          options,
          call,
          context.abortSignal,
          resolved.workspacePath ?? undefined,
          convId,
          resolved.isRemote,
          context
        )
        if (!planned) return undefined
        const signalKey = `review:${call.id}`
        const answer = await options.durableGate.readDecision(api, signalKey, context)
        if (answer !== undefined) return planned.evaluate(answer)
        return options.durableGate.park(
          {
            taskId: api.taskId,
            conversationId: api.conversationId,
            signalKey,
            request: planned.request,
          },
          context
        )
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
