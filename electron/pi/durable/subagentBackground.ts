import {
  configure,
  defineDoc,
  defineSignal,
  defineTask,
  defineTool,
  type ConversationId,
  type TaskId,
  type ToolRegistration,
} from '@earendil-works/pi-durable'
import { arr, num, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { buildChildAgentChange, type SubagentPreset } from './subagentAgents'

export type BackgroundSubagentEntry = {
  name: string
  conversationId: ConversationId
  anchorTaskId: TaskId
  spawnTaskId: TaskId
  preset: string | null
  status: 'running' | 'stopped'
}

type SubagentRegistryState = {
  agents: Record<string, BackgroundSubagentEntry>
}

/** Conversation-scoped registry of background subagents spawned by this conversation. */
export const SubagentRegistryDoc = defineDoc<SubagentRegistryState>({
  kind: 'openpi.subagents.registry',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ agents: {} }),
  checkpointWhen: () => false,
})

export const StopSubagentSignal = defineSignal({
  name: 'openpi.subagent.stop',
  version: 1,
  schema: obj({ reason: str() }),
})

/**
 * Long-lived background anchor task owning a background subagent's child conversation so
 * aborting the parent conversation does not kill background subagents unless explicitly stopped.
 */
export const SubagentAnchorTask = defineTask<{ name: string }, { phase: 'parked' }, null>({
  name: 'openpi.subagent.anchor',
  version: 1,
  initial: () => ({ phase: 'parked' }),
  phases: {
    parked: async (_task, runtime, context) => {
      const stopSignal = await runtime.readSignal(StopSubagentSignal, 'stop', context)
      if (stopSignal?.kind === 'value') {
        await runtime.commit(
          () => ({ status: 'terminal', outcome: { status: 'completed', result: null } }),
          context
        )
        return
      }
      await runtime.commit(
        () => ({
          status: 'sleeping',
          signals: [StopSubagentSignal.key('stop')],
          checkpoint: { phase: 'parked' },
        }),
        context
      )
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context),
})

const spawnParams = obj({
  name: str({ description: 'Unique name for the background subagent', minLength: 1 }),
  task: str({ description: 'Initial task prompt for the background subagent', minLength: 1 }),
  preset: opt(str({ description: 'Optional agent preset name from .pi/agents/*.md' })),
})
const spawnOutput = obj({ name: str(), conversationId: num(), status: str() })

const messageParams = obj({
  name: str({ description: 'Name of the background subagent', minLength: 1 }),
  message: str({ description: 'Message to send to the subagent', minLength: 1 }),
  mode: opt(oneOf(['steer', 'followUp'])),
})
const messageOutput = obj({ name: str(), conversationId: num(), status: str() })

const stopParams = obj({
  name: str({ description: 'Name of the background subagent to stop', minLength: 1 }),
})
const stopOutput = obj({ name: str(), conversationId: num(), status: str() })

const listOutput = obj({
  subagents: arr(obj({ name: str(), conversationId: num(), status: str(), preset: opt(str()) })),
})

export function findSubagentPreset(
  presets: readonly SubagentPreset[],
  name: string | undefined
): SubagentPreset | undefined {
  if (!name) return undefined
  const key = name.trim().toLowerCase()
  return presets.find((candidate) => candidate.name.toLowerCase() === key)
}

export function createBackgroundSubagentTools(
  presets: readonly SubagentPreset[]
): ToolRegistration[] {
  const spawnTool = defineTool({
    name: 'subagent_spawn',
    description: 'Spawn a persistent background subagent that continues across parent turns.',
    parameters: spawnParams,
    structuredOutputSchema: spawnOutput,
    execute: async (args, api, context) => {
      const preset = findSubagentPreset(presets, args.preset)
      if (args.preset && !preset) {
        return {
          output: [{ type: 'text', text: `Unknown subagent preset: ${args.preset}` }],
          isError: true,
        }
      }
      const parentAgent = await api.agent(context)
      const outcome = await api.commit(async (tx) => {
        const reg = await tx.doc(SubagentRegistryDoc, api.conversationId)
        const existing = Object.hasOwn(reg.agents, args.name) ? reg.agents[args.name] : undefined
        if (existing && existing.status === 'running') {
          return { entry: existing, alreadyRunning: existing.spawnTaskId !== api.taskId }
        }
        const anchorTaskId = await tx.createTask(
          SubagentAnchorTask,
          { name: args.name },
          {
            conversationId: api.conversationId,
            ownership: { kind: 'conversation' },
            background: true,
          }
        )
        const conv = await tx.createConversation({
          ownership: { kind: 'task', taskId: anchorTaskId },
        })
        await configure(tx, conv.id, buildChildAgentChange(preset, parentAgent))
        const entry: BackgroundSubagentEntry = {
          name: args.name,
          conversationId: conv.id,
          anchorTaskId,
          spawnTaskId: api.taskId,
          preset: preset ? preset.name : null,
          status: 'running',
        }
        reg.agents[args.name] = entry
        return { entry, alreadyRunning: false }
      }, context)

      if (outcome.alreadyRunning) {
        return {
          output: [
            {
              type: 'text',
              text: `Background subagent "${args.name}" is already running; use subagent_message or subagent_stop.`,
            },
          ],
          isError: true,
        }
      }

      const created = outcome.entry
      const child = await api.conversation(created.conversationId, context)
      if (!child) {
        return {
          output: [{ type: 'text', text: `Conversation for "${created.name}" is unavailable.` }],
          isError: true,
        }
      }
      await child.submit(
        { type: 'input', content: args.task, requestId: `spawn:${api.taskId}` },
        context
      )
      const payload = {
        name: created.name,
        conversationId: created.conversationId,
        status: 'started',
      }
      return {
        output: [
          {
            type: 'text',
            text: `Spawned background subagent "${created.name}" (conversation ${created.conversationId}).`,
          },
        ],
        structuredOutput: payload,
      }
    },
  })

  const messageTool = defineTool({
    name: 'subagent_message',
    description: 'Send a steer or follow-up message to a running background subagent.',
    parameters: messageParams,
    structuredOutputSchema: messageOutput,
    execute: async (args, api, context) => {
      const reg = await api.snapshot(SubagentRegistryDoc, api.conversationId, context)
      const target = reg && Object.hasOwn(reg.agents, args.name) ? reg.agents[args.name] : undefined
      if (!target || target.status !== 'running') {
        return {
          output: [{ type: 'text', text: `Background subagent "${args.name}" is not running.` }],
          isError: true,
        }
      }
      const child = await api.conversation(target.conversationId, context)
      if (!child) {
        return {
          output: [{ type: 'text', text: `Conversation for "${args.name}" is unavailable.` }],
          isError: true,
        }
      }
      await child.submit(
        {
          type: 'input',
          content: args.message,
          whenBusy: args.mode ?? 'followUp',
          requestId: `msg:${api.taskId}`,
        },
        context
      )
      return {
        output: [{ type: 'text', text: `Queued message for "${target.name}".` }],
        structuredOutput: {
          name: target.name,
          conversationId: target.conversationId,
          status: 'queued',
        },
      }
    },
  })

  const stopTool = defineTool({
    name: 'subagent_stop',
    description: 'Stop a running background subagent and abort its active work.',
    parameters: stopParams,
    structuredOutputSchema: stopOutput,
    execute: async (args, api, context) => {
      const reg = await api.snapshot(SubagentRegistryDoc, api.conversationId, context)
      const target = reg && Object.hasOwn(reg.agents, args.name) ? reg.agents[args.name] : undefined
      if (!target) {
        return {
          output: [{ type: 'text', text: `Background subagent "${args.name}" was not found.` }],
          isError: true,
        }
      }
      const child = await api.conversation(target.conversationId, context)
      await child?.abort(context, { background: true })
      await api.commit(async (tx) => {
        await tx.signal(target.anchorTaskId, StopSubagentSignal, 'stop', { reason: 'stopped' })
        const doc = await tx.doc(SubagentRegistryDoc, api.conversationId)
        const existing = Object.hasOwn(doc.agents, args.name) ? doc.agents[args.name] : undefined
        if (existing) existing.status = 'stopped'
      }, context)
      return {
        output: [{ type: 'text', text: `Stopped background subagent "${target.name}".` }],
        structuredOutput: {
          name: target.name,
          conversationId: target.conversationId,
          status: 'stopped',
        },
      }
    },
  })

  const listTool = defineTool({
    name: 'subagent_list',
    description: 'List background subagents spawned in this conversation.',
    parameters: obj({}),
    structuredOutputSchema: listOutput,
    replay: 'safe',
    execute: async (_args, api, context) => {
      const reg = await api.snapshot(SubagentRegistryDoc, api.conversationId, context)
      const subagents = Object.values(reg?.agents ?? {}).map((entry) => {
        const item: { name: string; conversationId: number; status: string; preset?: string } = {
          name: entry.name,
          conversationId: entry.conversationId,
          status: entry.status,
        }
        if (entry.preset !== null) item.preset = entry.preset
        return item
      })
      return {
        output: [{ type: 'text', text: JSON.stringify(subagents) }],
        structuredOutput: { subagents },
      }
    },
  })

  return [spawnTool, messageTool, stopTool, listTool]
}
