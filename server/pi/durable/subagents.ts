import type { JsonValue } from '@earendil-works/chord/json'
import {
  configure,
  defineExtension,
  defineTool,
  type Extension,
  type ToolRegistration,
} from '@earendil-works/pi-durable'
import { num, obj, oneOf, opt, str, unknown } from '@earendil-works/pi-schema'
import { findSafeSubagentForkEntry } from './subagentFork'
import {
  appendSchemaInstruction,
  compileSubagentOutputSchema,
  readSubagentAnswer,
  validateAndRepairSubagentOutput,
} from './subagentSchema'
import {
  buildChildAgentChange,
  SUBAGENTS_EXTENSION_NAME,
  type SubagentForeignExtensionsSource,
  type SubagentResolveContext,
  type SubagentSettingsSource,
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
  fallbackSuccessNotice,
  runForegroundWithFailover,
  type FailoverTrailEntry,
} from './subagentFailover'
import {
  normalizeSubagentTitle,
  recordForegroundRunSettled,
  recordForegroundRunStart,
  summarizeTaskPreview,
  type ForegroundSubagentEntry,
  type ForegroundSubagentStatus,
} from './subagentForeground'
import { parseThinkingLevel, resolveSubagentModelPlan } from './subagentModels'
import { writeSubagentPresetBounds } from './subagentPolicy'

export { SubagentAnchorTask, SubagentRegistryDoc }

const runParams = obj({
  title: opt(str({ description: 'Short 2-5 word Title Case role/display title for the UI.' })),
  task: str({ description: 'Task prompt for the foreground subagent', minLength: 1 }),
  preset: opt(str({ description: 'Optional agent preset name from .pi/agents/*.md' })),
  context: opt(
    oneOf(['fresh', 'fork'], {
      description: '"fresh" (default) starts clean; "fork" inherits history before this call.',
    })
  ),
  schema: opt(
    unknown({ description: 'Optional JSON Schema for reply (no $ref, <=16 KiB, depth <=8).' })
  ),
  thinking: opt(
    oneOf(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], {
      description: 'Optional thinking level applied only when preset/settings omit thinking',
    })
  ),
})
const runOutput = obj({ status: str(), conversationId: num(), answer: str(), data: opt(unknown()) })

/**
 * Native Durable subagents extension (`openpi.subagents`):
 * - `subagent`: foreground task-owned child conversation (aborts bottom-up with parent).
 * - `subagent_spawn` / `subagent_message` / `subagent_stop` / `subagent_list`: persistent
 *   background subagents anchored on a `{ background: true }` task boundary.
 */
export function createSubagentsExtension(
  presetSource: SubagentPresetSource = [],
  foreignExtensionsFor?: SubagentForeignExtensionsSource,
  settingsFor?: SubagentSettingsSource
): Extension<ToolRegistration> {
  const runTool = defineTool({
    name: 'subagent',
    description:
      'Run a foreground subagent in a child conversation and wait for its answer. Always set a short 2-5 word Title Case title (e.g. "Codebase Explorer", "PR Diff Reviewer"). For persistent background subagents across turns, discover subagent_spawn, subagent_message, subagent_stop, and subagent_list via tool_search.',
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
      const settings = settingsFor ? await settingsFor(parentAgent.cwd, resolveCtx) : undefined
      const plan = await resolveSubagentModelPlan({
        preset,
        settings,
        parentModel: parentAgent.model,
        parentThinking: parentAgent.thinkingLevel,
        requestedThinking: parseThinkingLevel(args.thinking),
        models: api.models,
      })
      if (!plan.ok) {
        return { output: [{ type: 'text', text: plan.error }], isError: true }
      }
      const primary = plan.candidates[0]
      const presetName = preset?.name ?? args.preset ?? null
      const title = normalizeSubagentTitle(args.title)
      const taskPreview = summarizeTaskPreview(args.task)
      const compiledSchema =
        args.schema !== undefined ? compileSubagentOutputSchema(args.schema) : undefined
      if (compiledSchema && !compiledSchema.ok) {
        return { output: [{ type: 'text', text: compiledSchema.error }], isError: true }
      }
      const effectiveTask = compiledSchema?.ok
        ? appendSchemaInstruction(args.task, compiledSchema.json)
        : args.task
      const wantsFork = args.context === 'fork'
      // Resolve before `api.commit` because `ensureState` reads snapshots on the Session line.
      const foreign = foreignExtensionsFor
        ? await foreignExtensionsFor(parentAgent.cwd, resolveCtx)
        : undefined
      const childId = await api.commit(async (tx) => {
        const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0]
        if (existing !== undefined) return existing.id
        const ownership = { kind: 'task' as const, taskId: api.taskId }
        const forkAt = wantsFork
          ? await findSafeSubagentForkEntry(tx, api.conversationId, api.callId)
          : undefined
        const created =
          forkAt !== undefined
            ? await tx.forkConversation(api.conversationId, forkAt, { ownership })
            : await tx.createConversation({ ownership })
        const modelOverride = primary
          ? { model: primary.ref, thinkingLevel: primary.thinkingLevel }
          : undefined
        await configure(
          tx,
          created.id,
          buildChildAgentChange(preset, parentAgent, foreign, modelOverride)
        )
        await writeSubagentPresetBounds(tx, created.id, preset)
        return created.id
      }, context)
      await api.commit(async (tx) => {
        const runEntry: ForegroundSubagentEntry = {
          taskId: api.taskId,
          conversationId: childId,
          preset: presetName,
          taskPreview,
          status: 'running',
          startedAt: Date.now(),
        }
        if (title !== undefined) runEntry.title = title
        if (primary) {
          runEntry.model = primary.label
          runEntry.thinkingLevel = primary.thinkingLevel
        }
        await recordForegroundRunStart(tx, api.conversationId, runEntry)
      }, context)

      const startDetails: Record<string, string | number | null> = {
        conversationId: childId,
        preset: presetName,
        task: taskPreview,
        status: 'running',
      }
      if (title !== undefined) startDetails.title = title
      if (primary) {
        startDetails.model = primary.label
        startDetails.thinkingLevel = primary.thinkingLevel
      }
      await api.details(startDetails, context)
      const child = await api.conversation(childId, context)
      if (!child) {
        return {
          output: [{ type: 'text', text: `Child conversation ${childId} not found` }],
          isError: true,
        }
      }

      const initialRun = await runForegroundWithFailover({
        child,
        childId,
        task: effectiveTask,
        candidates: plan.candidates,
        startDetails,
        api,
        context,
      })
      const { usedCandidate, trail } = initialRun
      const checked = compiledSchema?.ok
        ? await validateAndRepairSubagentOutput({
            compiledSchema,
            settled: initialRun.settled,
            child,
            api,
            context,
          })
        : {
            settled: initialRun.settled,
            answer: await readSubagentAnswer(initialRun.settled, api, context),
            data: undefined,
            schemaError: undefined,
          }
      const { settled, answer, data: structuredData, schemaError } = checked

      const runStatus: Exclude<ForegroundSubagentStatus, 'running'> =
        settled.status === 'done' && !schemaError
          ? 'completed'
          : settled.status === 'unanswered' && settled.reason === 'aborted'
            ? 'aborted'
            : 'failed'
      const failure =
        schemaError ??
        (settled.status === 'unanswered' && settled.reason !== 'aborted'
          ? settled.reason
          : undefined)
      await api.commit(async (tx) => {
        const settledUpdate: {
          status: Exclude<ForegroundSubagentStatus, 'running'>
          completedAt: number
          failure?: string
          model?: string
          thinkingLevel?: string
          failoverTrail?: FailoverTrailEntry[]
        } = { status: runStatus, completedAt: Date.now() }
        if (failure !== undefined) settledUpdate.failure = failure
        if (usedCandidate) {
          settledUpdate.model = usedCandidate.label
          settledUpdate.thinkingLevel = usedCandidate.thinkingLevel
        }
        if (trail.length > 0) settledUpdate.failoverTrail = trail
        await recordForegroundRunSettled(tx, api.conversationId, api.taskId, settledUpdate)
      }, context)

      const finalAnswer =
        settled.status === 'done' && trail.length > 0 && usedCandidate
          ? `${answer}\n\n${fallbackSuccessNotice(usedCandidate.label, trail)}`.trim()
          : answer
      const payload: {
        status: string
        conversationId: number
        answer: string
        data?: JsonValue
      } = { status: settled.status, conversationId: childId, answer: finalAnswer }
      if (structuredData !== undefined) payload.data = structuredData
      const endDetails: Record<string, string | number | null> = {
        conversationId: childId,
        preset: presetName,
        task: taskPreview,
        status: runStatus,
      }
      if (title !== undefined) endDetails.title = title
      if (usedCandidate) {
        endDetails.model = usedCandidate.label
        endDetails.thinkingLevel = usedCandidate.thinkingLevel
      }
      if (schemaError) {
        return {
          output: [
            { type: 'text', text: `Subagent output failed schema validation: ${schemaError}` },
          ],
          isError: true,
          details: endDetails,
        }
      }
      return {
        output: [{ type: 'text', text: finalAnswer || settled.status }],
        structuredOutput: payload,
        details: endDetails,
      }
    },
  })

  return defineExtension({
    name: SUBAGENTS_EXTENSION_NAME,
    tasks: [SubagentAnchorTask],
    tools: [
      runTool,
      ...createBackgroundSubagentTools(presetSource, foreignExtensionsFor, settingsFor),
    ],
  })
}
