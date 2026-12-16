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
import {
  normalizeSubagentTitle,
  recordForegroundRunSettled,
  recordForegroundRunStart,
  summarizeTaskPreview,
  type ForegroundSubagentEntry,
  type ForegroundSubagentStatus,
} from './subagentForeground'
import { writeSubagentPresetBounds } from './subagentPolicy'
import { messageText } from './text'

export { SubagentAnchorTask, SubagentRegistryDoc }

const runParams = obj({
  title: opt(
    str({
      description:
        'Short 2-5 word Title Case role/display title shown in the UI (e.g. "Codebase Explorer", "PR Diff Reviewer", "CSS Layout Auditor"). Always provide a distinct title so sibling subagents are easy to tell apart.',
    })
  ),
  task: str({ description: 'Task prompt for the foreground subagent', minLength: 1 }),
  preset: opt(str({ description: 'Optional agent preset name from .pi/agents/*.md' })),
})
const runOutput = obj({ status: str(), conversationId: num(), answer: str() })

/**
 * Native Durable subagents extension (`openpi.subagents`):
 * - `subagent`: foreground task-owned child conversation (aborts bottom-up with parent).
 * - `subagent_spawn` / `subagent_message` / `subagent_stop` / `subagent_list`: persistent
 *   background subagents anchored on a `{ background: true }` task boundary.
 */
export function createSubagentsExtension(
  presetSource: SubagentPresetSource = [],
  foreignExtensionsFor?: SubagentForeignExtensionsSource
): Extension<ToolRegistration> {
  const runTool = defineTool({
    name: 'subagent',
    description:
      'Run a foreground subagent in a child conversation and wait for its answer. Always set a short 2-5 word Title Case title (e.g. "Codebase Explorer", "PR Diff Reviewer").',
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
      const presetName = preset?.name ?? args.preset ?? null
      const title = normalizeSubagentTitle(args.title)
      const taskPreview = summarizeTaskPreview(args.task)
      // Resolve before `api.commit` because `ensureState` reads snapshots on the Session line.
      const foreign = foreignExtensionsFor
        ? await foreignExtensionsFor(parentAgent.cwd, resolveCtx)
        : undefined
      const childId = await api.commit(async (tx) => {
        const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0]
        const targetId =
          existing !== undefined
            ? existing.id
            : (await tx.createConversation({ ownership: { kind: 'task', taskId: api.taskId } })).id
        if (existing === undefined) {
          await configure(tx, targetId, buildChildAgentChange(preset, parentAgent, foreign))
          await writeSubagentPresetBounds(tx, targetId, preset)
        }
        const runEntry: ForegroundSubagentEntry = {
          taskId: api.taskId,
          conversationId: targetId,
          preset: presetName,
          taskPreview,
          status: 'running',
          startedAt: Date.now(),
        }
        if (title !== undefined) runEntry.title = title
        await recordForegroundRunStart(tx, api.conversationId, runEntry)
        return targetId
      }, context)

      const startDetails: Record<string, string | number | null> = {
        conversationId: childId,
        preset: presetName,
        task: taskPreview,
        status: 'running',
      }
      if (title !== undefined) startDetails.title = title
      await api.details(startDetails, context)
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
      const runStatus: Exclude<ForegroundSubagentStatus, 'running'> =
        settled.status === 'done'
          ? 'completed'
          : settled.status === 'unanswered' && settled.reason === 'aborted'
            ? 'aborted'
            : 'failed'
      const failure =
        settled.status === 'unanswered' && settled.reason !== 'aborted' ? settled.reason : undefined
      const answer = await api.commit(async (tx) => {
        let text = ''
        if (settled.status === 'done' && settled.type === 'input') {
          const entry = await tx.entry(AssistantEntry, settled.answer)
          text = messageText(entry?.model?.[0]) ?? ''
        }
        const settledUpdate: {
          status: Exclude<ForegroundSubagentStatus, 'running'>
          completedAt: number
          failure?: string
        } = { status: runStatus, completedAt: Date.now() }
        if (failure !== undefined) settledUpdate.failure = failure
        await recordForegroundRunSettled(tx, api.conversationId, api.taskId, settledUpdate)
        return text
      }, context)
      const payload = { status: settled.status, conversationId: childId, answer }
      const endDetails: Record<string, string | number | null> = {
        conversationId: childId,
        preset: presetName,
        task: taskPreview,
        status: runStatus,
      }
      if (title !== undefined) endDetails.title = title
      return {
        output: [{ type: 'text', text: answer || settled.status }],
        structuredOutput: payload,
        details: endDetails,
      }
    },
  })

  return defineExtension({
    name: SUBAGENTS_EXTENSION_NAME,
    tasks: [SubagentAnchorTask],
    tools: [runTool, ...createBackgroundSubagentTools(presetSource, foreignExtensionsFor)],
  })
}
