import type { ModelThinkingLevel, Models, MutableModels } from '@earendil-works/pi-ai'
import type { EntryRecord, Report, TaskGraph, UserInput } from '@earendil-works/pi-durable'
export type { EntryRecord, TaskGraph }
import type { CustomizationDiagnostic } from '../../../src/lib/ipc'
import type { SshTarget } from './executionEnv'
import type { DurablePolicyOptions } from './policy'
import type { DurableReviewOptions } from './review'
import type { SessionFileHeader, SessionFileResult } from './sessionFile'
import type { BashResult } from './bash'
import type { DurableStats } from './stats'

/** Provider/model the durable conversation runs with (resolved through pi-ai `Models`). */
export interface DurableModelRef {
  provider: string
  modelId: string
}

/** One transcript entry as the adapter exposes it: structural facts plus assistant/user text when present. */
export interface DurableEntrySnapshot {
  id: number
  kind: string
  text?: string
}

/** Structural watch view of the root conversation (mapped from pi-durable `ConversationView`). */
export interface DurableView {
  conversationId: number
  entries: DurableEntrySnapshot[]
}

/** Outcome of one durable prompt, settled. */
export interface DurableSubmitResult {
  status: 'done' | 'unanswered'
  /** Text of the final assistant answer, when the run answered. */
  answerText?: string
  /** Unanswered reason code from the submission record, when present. */
  reason?: string
}

/** Storage backend for the durable store. */
export type DurableBackend = 'jsonl' | 'sqlite' | 'memory'

/** Outcome of a manual compaction. `nothing` means the conversation was too small to summarize. */
export type DurableCompaction =
  | { status: 'compacted' }
  | { status: 'nothing' }
  | { status: 'failed'; message: string }

/** A queued message: admission is done, `settled` resolves when its run finishes. */
export interface DurableQueued {
  settled: Promise<DurableSubmitResult>
}

export interface DurableHarnessOptions {
  /** Directory for the SQLite or JSONL store; required for `sqlite`/`jsonl`, ignored for `memory`. */
  directory?: string
  /**
   * Reports that a task faulted, was interrupted, or storage failed. Forwarded from pi-durable
   * because a faulted task is otherwise invisible: the prompt simply stops answering.
   */
  onReport?: (report: Report) => void
  backend?: DurableBackend
  /**
   * Reopening an existing session: fail when the store directory is missing instead of letting the
   * backend create an empty one, which the next export would write over the session's history.
   */
  requireStore?: boolean
  /** Model the root conversation runs. */
  model: DurableModelRef
  /**
   * Model registry to run against. Production passes the SDK's `ModelRuntime` (it implements
   * `Models`), so auth.json, models.json and OAuth are shared with the SDK path instead of being
   * rebuilt. Omit to use a fresh registry that `registerProviders` populates (tests).
   */
  models?: Models
  /** Register pi-ai providers (e.g. the faux provider in tests) before any request. */
  registerProviders?: (models: MutableModels) => void
  /** User agent dir (`~/.pi/agent`); customizations are discovered from it. */
  userAgentDir?: string
  /** Active workspace root: project customizations and out-of-workspace policy checks. */
  workspacePath?: string | null
  /** Install the desktop policy gate (`beforeTool`) on tool calls. Defaults to true. */
  policy?: boolean | DurablePolicyWiring
  /**
   * Install the pre-apply review gate (`beforeTool`) on file-changing tool calls. Omit when the
   * user has not enabled it: the hook then never asks, so leaving it installed costs nothing.
   */
  review?: DurableReviewWiring
  /** Install pi-durable's built-in coding tools (read/write/edit/bash). Defaults to true. */
  tools?: boolean
  /** Compaction policy overrides, e.g. a small `keepRecentTokens` so a short conversation compacts (tests). */
  compaction?: { keepRecentTokens?: number }
  /**
   * Open these conversations of the store (oldest branch first, the active one last) instead of
   * the root: a forked or navigated session's own.
   */
  conversationIds?: number[]
  /** Read `.mcp.json` and bridge its servers (requires `projectTrusted` for the project file). */
  mcp?: boolean
  /** Install `@earendil-works/pi-durable/codemode` (QuickJS sandbox). Defaults to true unless disabled in settings. */
  codemode?: boolean
  /** Install native `openpi.subagents` durable extension. Defaults to true when `tools !== false`. */
  subagents?: boolean
  /** Install the `openpi.browser` agent tools (deferred). Remote opens reject control inside the tools. */
  browserAgent?: DurableBrowserAgentWiring
  /** Optional SSH remote target for `@earendil-works/pi-env` `RemoteExecutionEnv`. */
  remote?: SshTarget
  /** Enable local `@earendil-works/pi-env` daemon (`LocalExecutionEnv`). Defaults to true for sqlite/jsonl, false for memory. */
  useLocalDaemon?: boolean
  /** Whether the workspace is trusted, gating `.pi/mcp.json`, project `AGENTS.md`, and project extensions. */
  projectTrusted?: boolean
}

/** Everything the policy hook needs except the cwd, which the harness supplies. */
export type DurablePolicyWiring = Pick<DurablePolicyOptions, 'ask' | 'timeoutMs'>

/** Everything the review hook needs except the cwd, which the harness supplies. */
export type DurableReviewWiring = Omit<DurableReviewOptions, 'workspacePath'>
export type { WebToolsWiring } from './webTools'

/** Everything the `openpi.browser` tools need from the host. */
export interface DurableBrowserAgentWiring {
  /** The app-wide control bridge (electron/services/browser/browserAgentBridge). */
  getBridge: () => import('../../services/browser/browserAgentBridge').BrowserAgentBridge | null
  /** The approval ask, shared with the policy/review gates (uiGate.ask). */
  ask?: import('./reviewAsk').ReviewAsk
  /**
   * Watch a conversation's run settle — covers conversations nobody tracks
   * (subagent children), so the control lock always releases at run end.
   */
  watchRunSettled?: (conversationId: number, onSettled: () => void) => Promise<() => Promise<void>>
}

/** What a `navigate_tree` did: the new leaf's line (null before the first message), and any text to edit. */
export interface DurableNavigation {
  /** False when the leaf was already there, so no branch was made. */
  switched: boolean
  leafLineId: string | null
  /** Decimal `EntryRecord.id` string matching `OpenPiConversationView` and durable `/map` nodes. */
  leafEntryId: string | null
  editorText?: string
}

export interface DurableHarness {
  /**
   * Submit one input and wait for the run to settle. `text` must already be through `renderInput`:
   * expansion happens once, at the call site, so a template body that starts with another `/name`
   * is not expanded a second time.
   */
  prompt(content: UserInput): Promise<DurableSubmitResult>
  /** The agent's stored choices, resolved: the thinking level in force, and the model when set. */
  agentState(): Promise<{ model?: DurableModelRef; thinkingLevel: ModelThinkingLevel }>
  /** Change the model and/or thinking level for the next request; a given field replaces the stored one. */
  configure(change: { model?: DurableModelRef; thinkingLevel?: ModelThinkingLevel }): Promise<void>
  /** Record the session's display name as a passive entry (appended at once, even mid-run). */
  setSessionName(name: string): Promise<void>
  /**
   * Summarize older context, waiting for the compaction task to finish. The summary replaces the
   * older entries in the model's context; the full history stays in the store and the export.
   */
  compact(instructions?: string): Promise<DurableCompaction>
  /**
   * Run one of the user's own shell commands in the workspace and record it in the conversation.
   * The model sees it on its next request unless `excludeFromContext`. Resolves with the result
   * once the command ends; rejects when the shell cannot start.
   */
  executeBash(command: string, options?: { excludeFromContext?: boolean }): Promise<BashResult>
  /**
   * Fork the conversation after the exported entry `lineId` (the id the session file and the
   * renderer use). The fork is a new conversation of the same store, with the history up to and
   * including that entry; this conversation is unchanged. Returns the fork's conversation id.
   */
  fork(lineId: string, header: SessionFileHeader): Promise<number>
  /**
   * Move the session's leaf to an exported line, as the SDK's `navigateTree`: the conversation
   * continues from there in a new branch (a fork), and the abandoned one stays in the export.
   */
  navigate(lineId: string, header: SessionFileHeader): Promise<DurableNavigation>
  /** What the store is doing now: a compaction, any other live work, or nothing. */
  busy(): Promise<'compaction' | 'reply' | undefined>
  /** The conversations of this session, oldest branch first, the active one last. */
  conversationIds(): number[]
  /** Usage totals, message count, last answer and context fill, from pi-durable's own ledger. */
  stats(): Promise<DurableStats>
  /**
   * Queue a message for a run in progress: `steer` is delivered after the current turn's tool calls
   * and before the next model call, `followUp` only once the run has fully stopped. Resolves once
   * admitted, not once answered (like the SDK's `steer()`); `settled` tracks the outcome. With no
   * run in progress the message starts one. `text` must already be through `renderInput`.
   */
  queue(content: UserInput, mode: 'steer' | 'followUp'): Promise<DurableQueued>
  /**
   * Abort the root conversation: withdraw queued inputs, signal the live run, and resolve once it
   * is idle. A `prompt()` still awaiting the aborted run settles `unanswered`. Idempotent.
   */
  abort(): Promise<void>
  /** Expand a `/template args` or `/skill:name` input the way `prompt`/`queue` will. */
  renderInput(text: string): string
  /** Templates and slash-only skills discovered here, for the slash picker. */
  promptCommands(): Array<{ name: string; description: string; argHint?: string }>
  /** Subscribe to structural views; returns the unsubscribe function. */
  watch(onView: (view: DurableView) => void): () => void
  /** Watch the live task graph across all conversations (foreground & background subagents). */
  watchTaskGraph(onGraph: (graph: TaskGraph) => void): () => void
  /** Current structural view of the root conversation. */
  snapshot(): Promise<DurableView>
  /** Non-fatal diagnostics from resource discovery (customizations), surfaced like the SDK path. */
  diagnostics(): readonly CustomizationDiagnostic[]
  /**
   * Attach the renderer event feed for the root conversation; `onEvent` receives the snapshot first,
   * then each batch in the coding agent's event vocabulary.
   */
  watchEvents(onEvent: (event: Record<string, unknown>) => void): Promise<() => Promise<void>>
  /**
   * Write the root conversation as a Pi JSONL v3 session file. `header.sessionId` is the ownership key: only a
   * file carrying the same id is overwritten, any other session's file is refused.
   */
  exportSession(path: string, header: SessionFileHeader): Promise<SessionFileResult>
  /**
   * Settle once nothing in this session can still run.
   *
   * This is what resumes an interrupted run: pi-durable keeps an unsettled task and re-pends it on
   * open, but dispatch waits for scheduling to be enabled, and `harness.waitForIdle()` enables it
   * before waiting. Calling it on reopen is therefore both the resume and the wait — a separate
   * `resume()` call would be redundant, which is why there is not one here.
   */
  waitIdle(): Promise<void>
  close(): Promise<void>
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
