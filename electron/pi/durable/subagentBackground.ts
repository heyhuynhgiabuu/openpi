import { configure, defineTool, type ToolRegistration } from '@earendil-works/pi-durable'
import {
  buildChildAgentChange,
  findSubagentPreset,
  resolveSubagentPresets,
  type SubagentForeignExtensionsSource,
  type SubagentPresetSource,
  type SubagentResolveContext,
} from './subagentAgents'
import * as ctrl from './subagentControl'
import type { BackgroundSubagentEntry } from './subagentControl'
import { createSubagentListTool } from './subagentList'
import { writeSubagentPresetBounds } from './subagentPolicy'

export {
  findSubagentPreset,
  resolveSubagentPresets,
  type SubagentForeignExtensionsSource,
  type SubagentPresetSource,
  type SubagentResolveContext,
} from './subagentAgents'
export {
  StopSubagentSignal,
  SUBAGENT_SETTLED_KIND,
  SubagentAnchorTask,
  SubagentRegistryDoc,
  type BackgroundSubagentEntry,
} from './subagentControl'

export function createBackgroundSubagentTools(
  presetSource: SubagentPresetSource,
  foreignExtensionsFor?: SubagentForeignExtensionsSource
): ToolRegistration[] {
  const spawnTool = defineTool({
    name: 'subagent_spawn',
    description: 'Spawn a persistent background subagent that continues across parent turns.',
    parameters: ctrl.spawnParams,
    structuredOutputSchema: ctrl.spawnOutput,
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
      const spawnKey = `spawn:${api.taskId}`
      const outcome = await api.commit(async (tx) => {
        const reg = await tx.doc(ctrl.SubagentRegistryDoc, api.conversationId)
        const existing = Object.hasOwn(reg.agents, args.name) ? reg.agents[args.name] : undefined
        if (existing && existing.status === 'running') {
          return { entry: existing, alreadyRunning: existing.spawnTaskId !== api.taskId }
        }
        const anchorTaskId = await tx.createTask(
          ctrl.SubagentAnchorTask,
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
        await configure(tx, conv.id, buildChildAgentChange(preset, parentAgent, foreign))
        await writeSubagentPresetBounds(tx, conv.id, preset)
        const entry: BackgroundSubagentEntry = {
          name: args.name,
          conversationId: conv.id,
          anchorTaskId,
          spawnTaskId: api.taskId,
          preset: preset ? preset.name : null,
          status: 'running',
          startedAt: Date.now(),
          pendingTurnKeys: [spawnKey],
          wakeSeq: 0,
          completedTurns: 0,
          wakeupCount: 0,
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
      await api.details(
        {
          name: created.name,
          conversationId: Number(created.conversationId),
          preset: created.preset,
          status: 'starting',
        },
        context
      )
      const child = await api.conversation(created.conversationId, context)
      if (!child) {
        await api.commit(async (tx) => {
          await tx.signal(created.anchorTaskId, ctrl.StopSubagentSignal, 'stop', {
            reason: 'spawn_failed',
          })
          const doc = await tx.doc(ctrl.SubagentRegistryDoc, api.conversationId)
          if (doc.agents[created.name]?.anchorTaskId === created.anchorTaskId) {
            doc.agents[created.name].status = 'stopped'
          }
        }, context)
        return {
          output: [{ type: 'text', text: `Conversation for "${created.name}" is unavailable.` }],
          isError: true,
        }
      }
      await child.submit(
        {
          type: 'input',
          content: args.task,
          requestId: spawnKey,
          notify: { taskId: created.anchorTaskId, key: spawnKey },
        },
        context
      )
      const payload = {
        name: created.name,
        conversationId: Number(created.conversationId),
        status: 'started',
      }
      return {
        output: [
          {
            type: 'text',
            text: `Spawned background subagent "${created.name}" (conversation ${created.conversationId}).`,
          },
        ],
        details: { ...payload, preset: created.preset },
        structuredOutput: payload,
      }
    },
  })

  const messageTool = defineTool({
    name: 'subagent_message',
    description: 'Send a steer or follow-up message to a running background subagent.',
    parameters: ctrl.messageParams,
    structuredOutputSchema: ctrl.messageOutput,
    replay: 'safe',
    execute: async (args, api, context) => {
      const snap = await api.snapshot(ctrl.SubagentRegistryDoc, api.conversationId, context)
      const initial =
        snap && Object.hasOwn(snap.agents, args.name) ? snap.agents[args.name] : undefined
      if (!initial || initial.status !== 'running') {
        return {
          output: [{ type: 'text', text: `Background subagent "${args.name}" is not running.` }],
          isError: true,
        }
      }
      const child = await api.conversation(initial.conversationId, context)
      if (!child) {
        return {
          output: [{ type: 'text', text: `Conversation for "${args.name}" is unavailable.` }],
          isError: true,
        }
      }
      const msgKey = `msg:${api.taskId}`
      // Commit 1: atomically admit child submission + record pendingTurnKey/wakeSeq.
      // (`child.admit` and `tx.signal` both read-then-write tables, so they cannot share one tx.)
      const admitted = await api.commit(async (tx) => {
        const reg = await tx.doc(ctrl.SubagentRegistryDoc, api.conversationId)
        const target = Object.hasOwn(reg.agents, args.name) ? reg.agents[args.name] : undefined
        if (
          !target ||
          target.status !== 'running' ||
          target.anchorTaskId !== initial.anchorTaskId
        ) {
          return null
        }
        await child.admit(tx, {
          type: 'input',
          content: args.message,
          whenBusy: args.mode ?? 'followUp',
          requestId: msgKey,
          notify: { taskId: target.anchorTaskId, key: msgKey },
        })
        const keys = target.pendingTurnKeys ?? []
        let wakeSeq: number | null = null
        if (!keys.includes(msgKey)) {
          keys.push(msgKey)
          target.pendingTurnKeys = keys
          wakeSeq = (target.wakeSeq ?? 0) + 1
          target.wakeSeq = wakeSeq
        }
        return {
          name: target.name,
          conversationId: target.conversationId,
          anchorTaskId: target.anchorTaskId,
          wakeSeq,
        }
      }, context)

      if (!admitted) {
        return {
          output: [{ type: 'text', text: `Background subagent "${args.name}" is not running.` }],
          isError: true,
        }
      }
      // Commit 2: wake the sleeping anchor so it registers `SubmissionSettled.key(msgKey)`.
      const wakeSeq = admitted.wakeSeq
      if (wakeSeq !== null) {
        await api.commit(async (tx) => {
          await tx.signal(
            admitted.anchorTaskId,
            ctrl.WakeAnchorSignal,
            ctrl.subagentWakeKey(wakeSeq),
            { key: msgKey }
          )
        }, context)
      }
      const payload = {
        name: admitted.name,
        conversationId: Number(admitted.conversationId),
        status: 'queued',
      }
      return {
        output: [{ type: 'text', text: `Queued message for "${admitted.name}".` }],
        details: payload,
        structuredOutput: payload,
      }
    },
  })

  const stopTool = defineTool({
    name: 'subagent_stop',
    description: 'Stop a running background subagent and abort its active work.',
    parameters: ctrl.stopParams,
    structuredOutputSchema: ctrl.stopOutput,
    execute: async (args, api, context) => {
      const stopped = await api.commit(async (tx) => {
        const doc = await tx.doc(ctrl.SubagentRegistryDoc, api.conversationId)
        const target = Object.hasOwn(doc.agents, args.name) ? doc.agents[args.name] : undefined
        if (!target) return null
        await tx.signal(target.anchorTaskId, ctrl.StopSubagentSignal, 'stop', { reason: 'stopped' })
        target.status = 'stopped'
        return { name: target.name, conversationId: target.conversationId }
      }, context)
      if (!stopped) {
        return {
          output: [{ type: 'text', text: `Background subagent "${args.name}" was not found.` }],
          isError: true,
        }
      }
      const child = await api.conversation(stopped.conversationId, context)
      await child?.abort(context, { background: true })
      const payload = {
        name: stopped.name,
        conversationId: Number(stopped.conversationId),
        status: 'stopped',
      }
      return {
        output: [{ type: 'text', text: `Stopped background subagent "${stopped.name}".` }],
        details: payload,
        structuredOutput: payload,
      }
    },
  })

  return [spawnTool, messageTool, stopTool, createSubagentListTool()]
}
