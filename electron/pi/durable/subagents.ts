import {
  AssistantEntry,
  configure,
  defineExtension,
  defineTool,
  type Extension,
  type ToolRegistration,
} from '@earendil-works/pi-durable'
import { num, obj, opt, str } from '@earendil-works/pi-schema'
import {
  buildChildAgentChange,
  SUBAGENTS_EXTENSION_NAME,
  type SubagentForeignExtensionsSource,
  type SubagentResolveContext,
} from './subagentAgents'
import {
  createBackgroundSubagentTools,
  findSubagentPreset,
  resolveSubagentPresets,
  SubagentAnchorTask,
  SubagentRegistryDoc,
  type SubagentPresetSource,
} from './subagentBackground'
import { writeSubagentPresetBounds } from './subagentPolicy'
import { messageText } from './text'

export { SubagentAnchorTask, SubagentRegistryDoc }

const runParams = obj({
  task: str({ description: 'Task prompt for the foreground subagent', minLength: 1 }),
  preset: opt(str({ description: 'Optional agent preset name from .pi/agents/*.md' })),
})
const runOutput = obj({ status: str(), conversationId: num(), answer: str() })

/**
 * Native Durable subagents extension (`openpi.subagents`):
 * - `subagent_run`: foreground task-owned child conversation (aborts bottom-up with parent).
 * - `subagent_spawn` / `subagent_message` / `subagent_stop` / `subagent_list`: persistent
 *   background subagents anchored on a `{ background: true }` task boundary.
 */
export function createSubagentsExtension(
  presetSource: SubagentPresetSource = [],
  foreignExtensionsFor?: SubagentForeignExtensionsSource
): Extension<ToolRegistration> {
  const runTool = defineTool({
    name: 'subagent_run',
    description: 'Run a foreground subagent in a child conversation and wait for its answer.',
    parameters: runParams,
    structuredOutputSchema: runOutput,
    replay: 'safe',
    execute: async (args, api, context) => {
      const parentAgent = await api.agent(context)
      const resolveCtx: SubagentResolveContext = {
        conversationId: Number(api.conversationId),
        read: api,
        context,
      }
      const presets = await resolveSubagentPresets(presetSource, parentAgent.cwd, resolveCtx)
      const preset = findSubagentPreset(presets, args.preset)
      if (args.preset && !preset) {
        return {
          output: [{ type: 'text', text: `Unknown subagent preset: ${args.preset}` }],
          isError: true,
        }
      }
      // Resolve before `api.commit` because `ensureState` reads snapshots on the Session line.
      const foreign = foreignExtensionsFor
        ? await foreignExtensionsFor(parentAgent.cwd, resolveCtx)
        : undefined
      const childId = await api.commit(async (tx) => {
        const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0]
        if (existing !== undefined) return existing.id
        const created = await tx.createConversation({
          ownership: { kind: 'task', taskId: api.taskId },
        })
        await configure(tx, created.id, buildChildAgentChange(preset, parentAgent, foreign))
        await writeSubagentPresetBounds(tx, created.id, preset)
        return created.id
      }, context)

      await api.details({ conversationId: childId }, context)
      const child = await api.conversation(childId, context)
      if (!child) {
        return {
          output: [{ type: 'text', text: `Child conversation ${childId} not found` }],
          isError: true,
        }
      }
      const submission = await child.submit(
        { type: 'input', content: args.task, requestId: `subagent:${api.taskId}` },
        context
      )
      const settled = await submission.wait(context)
      let answer = ''
      if (settled.status === 'done' && settled.type === 'input') {
        const entry = await api.commit((tx) => tx.entry(AssistantEntry, settled.answer), context)
        answer = messageText(entry?.model?.[0]) ?? ''
      }
      const payload = { status: settled.status, conversationId: childId, answer }
      return {
        output: [{ type: 'text', text: answer || settled.status }],
        structuredOutput: payload,
      }
    },
  })

  return defineExtension({
    name: SUBAGENTS_EXTENSION_NAME,
    tasks: [SubagentAnchorTask],
    tools: [runTool, ...createBackgroundSubagentTools(presetSource, foreignExtensionsFor)],
  })
}
