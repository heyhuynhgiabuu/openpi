import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import type { EntryRecord } from '@earendil-works/pi-durable'
export type { EntryRecord }
import type { DurablePolicyOptions } from './policy'
import type { DurableReviewOptions } from './review'

/** Provider/model the durable conversation runs with (resolved through pi-ai `Models`). */
export interface DurableModelRef {
  provider: string
  modelId: string
}

/** Outcome of one durable prompt, settled. */
export interface DurableSubmitResult {
  status: 'done' | 'unanswered'
  /** Text of the final assistant answer, when the run answered. */
  answerText?: string
  /** Unanswered reason code from the submission record, when present. */
  reason?: string
}

/** Outcome of a manual compaction. `nothing` means the conversation was too small to summarize. */
export type DurableCompaction =
  | { status: 'compacted' }
  | { status: 'nothing' }
  | { status: 'failed'; message: string }

/** A queued message: admission is done, `settled` resolves when its run finishes. */
export interface DurableQueued {
  settled: Promise<DurableSubmitResult>
}

/** Everything the policy hook needs except the cwd, which the harness supplies. */
export type DurablePolicyWiring = Pick<DurablePolicyOptions, 'ask' | 'timeoutMs'>

/** Everything the review hook needs except the cwd, which the harness supplies. */
export type DurableReviewWiring = Omit<DurableReviewOptions, 'workspacePath'>
export type { WebToolsWiring } from './webTools'

/** What a `navigate_tree` did: the new leaf's line (null before the first message), and any text to edit. */
export interface DurableNavigation {
  /** False when the leaf was already there, so no branch was made. */
  switched: boolean
  leafLineId: string | null
  /** Decimal `EntryRecord.id` string matching `OpenPiConversationView` and durable `/map` nodes. */
  leafEntryId: string | null
  editorText?: string
}

export interface ManagedConversationState {
  conversationId: number
  cwd: string
  model?: DurableModelRef
  thinkingLevel: ModelThinkingLevel
}

export interface CreateConversationInput {
  cwd: string
  model: DurableModelRef
  thinkingLevel?: ModelThinkingLevel
  executionBackend?: 'local' | 'gondolin'
}

export interface OpenConversationInput {
  conversationId: number
  cwd: string
  /** All known sibling branch conversation IDs sharing this session root (oldest first). */
  branchConversationIds?: number[]
}

export interface ImportJsonlConversationInput {
  filePath: string
  cwd: string
  model: DurableModelRef
}

export interface ImportJsonlConversationResult {
  conversationId: number
  importResult: import('./importer').ImportResult
}
