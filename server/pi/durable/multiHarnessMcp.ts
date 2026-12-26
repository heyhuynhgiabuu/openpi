import type { Context } from '@earendil-works/chord/context'
import type { Conversation, Extension, Registry } from '@earendil-works/pi-durable'
import { mergeConversationBranches } from './branches'
import type { TrackedConversation } from './multiHarnessOps'
import type { CreateConversationInput, ManagedConversationState } from './multiHarnessTypes'
import { ASK_EXTENSION_NAME } from './askQuestion'
import { COCA_ARTIFACT_EXTENSION } from './artifacts'
import { COCA_SEARCH_EXTENSION } from './sessionSearch'
import { ORCHESTRATOR_EXTENSION_NAME } from './orchestratorDoc'
import { createQueuedTexts } from './queued'
import { SUBAGENTS_EXTENSION_NAME } from './subagentAgents'

const CHILD_EXCLUDED_EXTENSIONS: readonly string[] = [
  SUBAGENTS_EXTENSION_NAME,
  ORCHESTRATOR_EXTENSION_NAME,
  ASK_EXTENSION_NAME,
  COCA_ARTIFACT_EXTENSION,
  COCA_SEARCH_EXTENSION,
]

export function resolveRegistryExtensions(
  registry: Registry,
  names: readonly string[]
): Extension[] {
  const snap = registry.snapshot()
  const out: Extension[] = []
  for (const name of names) {
    const ext = snap.extension(name)
    if (ext) out.push(ext)
  }
  return out
}

export function buildAgentConfig(
  input: Pick<CreateConversationInput, 'model' | 'thinkingLevel'>,
  agentCwd: string,
  foreign: Extension[]
) {
  const agent: {
    model: CreateConversationInput['model']
    cwd: string
    thinkingLevel?: CreateConversationInput['thinkingLevel']
    extensions?: { remove: Extension[] }
  } = { model: input.model, cwd: agentCwd }
  if (input.thinkingLevel !== undefined) agent.thinkingLevel = input.thinkingLevel
  if (foreign.length > 0) agent.extensions = { remove: foreign }
  return agent
}

export function registerTrackedEntry(
  tracked: Map<number, TrackedConversation>,
  hydrate: (id: number, cwd: string) => void,
  conversation: Conversation,
  cwd: string,
  branches?: Conversation[]
): TrackedConversation {
  const id = Number(conversation.id)
  hydrate(id, cwd)
  const existing = tracked.get(id)
  if (existing) {
    existing.cwd = cwd
    if (branches?.length) {
      existing.branches = mergeConversationBranches(
        existing.branches,
        branches,
        existing.conversation
      )
    }
    return existing
  }
  const entry: TrackedConversation = {
    conversation,
    cwd,
    branches: branches ?? [conversation],
    queued: createQueuedTexts(),
    abortGeneration: 0,
  }
  tracked.set(id, entry)
  return entry
}

export async function toManagedConversationState(
  entry: TrackedConversation,
  ctx: Context
): Promise<ManagedConversationState> {
  const agent = await entry.conversation.agent(ctx)
  const state: ManagedConversationState = {
    conversationId: Number(entry.conversation.id),
    cwd: entry.cwd,
    thinkingLevel: agent.thinkingLevel,
  }
  if (agent.model) state.model = agent.model
  return state
}

/**
 * Per-conversation project MCP isolation helper for `openMultiDurableHarness`.
 * Excludes foreign workspaces' project `.pi/mcp.json` extensions via `extensions: { remove }`,
 * preserves `coca.subagents` removal on child conversations, and reconciles live children.
 */
export function createMcpIsolationReconciler(deps: {
  registry: Registry
  foreignMcpExtensionsFor: (cwd: string, isGondolin?: boolean) => string[]
  isGondolinConversation?: (id: number) => boolean
  childWorkspaces?: ReadonlyMap<number, string>
  getConversation?: (id: number) => Promise<Conversation | undefined>
  ctx: Context
}) {
  const removedByConv = new Map<number, string>()
  let reconcileChain: Promise<void> = Promise.resolve()

  const foreignExtensions = (cwd: string, isChild = false, isGondolin = false): Extension[] => {
    const snap = deps.registry.snapshot()
    const out: Extension[] = []
    if (isChild) {
      for (const name of CHILD_EXCLUDED_EXTENSIONS) {
        const ext = snap.extension(name)
        if (ext) out.push(ext)
      }
    }
    for (const name of deps.foreignMcpExtensionsFor(cwd, isGondolin)) {
      const ext = snap.extension(name)
      if (ext && !out.some((e) => e.name === ext.name)) out.push(ext)
    }
    return out
  }

  const keyFor = (exts: readonly Extension[]): string =>
    exts
      .map((e) => e.name)
      .sort()
      .join('\u0000')

  const applyOne = async (conv: Conversation, cwd: string, isChild: boolean): Promise<void> => {
    const id = Number(conv.id)
    const isGondolin = deps.isGondolinConversation?.(id) === true
    const removed = foreignExtensions(cwd, isChild, isGondolin)
    const key = keyFor(removed)
    if ((removedByConv.get(id) ?? '') === key) return
    removedByConv.set(id, key)
    await conv.configure({ extensions: removed.length > 0 ? { remove: removed } : null }, deps.ctx)
  }

  return {
    foreignExtensions,
    record(conversationId: number, exts: readonly Extension[]): void {
      removedByConv.set(conversationId, keyFor(exts))
    },
    reconcile(targets: Iterable<TrackedConversation>): Promise<void> {
      const snapshot = [...targets]
      const run = reconcileChain.then(async () => {
        const seen = new Set<number>()
        for (const entry of snapshot) {
          const id = Number(entry.conversation.id)
          seen.add(id)
          const isChild = Boolean(deps.childWorkspaces?.has(id))
          await applyOne(entry.conversation, entry.cwd, isChild)
        }
        if (!deps.childWorkspaces || !deps.getConversation) return
        for (const [childId, childCwd] of deps.childWorkspaces) {
          if (seen.has(childId)) continue
          const conv = await deps.getConversation(childId).catch(() => undefined)
          if (conv) await applyOne(conv, childCwd, true).catch(() => undefined)
        }
      })
      reconcileChain = run.catch(() => undefined)
      return run
    },
    clear(): void {
      removedByConv.clear()
    },
  }
}
