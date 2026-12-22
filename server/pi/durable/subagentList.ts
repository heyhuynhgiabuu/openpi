import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable'
import { obj } from '@earendil-works/pi-schema'
import {
  listOutput,
  StopSubagentSignal,
  stopOutput,
  stopParams,
  SubagentRegistryDoc,
} from './subagentControl'

export function createSubagentStopTool(): ToolRegistration {
  return defineTool({
    name: 'subagent_stop',
    description: 'Stop a running background subagent and abort its active work.',
    deferred: true,
    parameters: stopParams,
    structuredOutputSchema: stopOutput,
    execute: async (args, api, context) => {
      const stopped = await api.commit(async (tx) => {
        const doc = await tx.doc(SubagentRegistryDoc, api.conversationId)
        const target = Object.hasOwn(doc.agents, args.name) ? doc.agents[args.name] : undefined
        if (!target) return null
        await tx.signal(target.anchorTaskId, StopSubagentSignal, 'stop', { reason: 'stopped' })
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
}

export function createSubagentListTool(): ToolRegistration {
  return defineTool({
    name: 'subagent_list',
    description: 'List background subagents spawned in this conversation.',
    deferred: true,
    parameters: obj({}),
    structuredOutputSchema: listOutput,
    replay: 'safe',
    execute: async (_args, api, context) => {
      const reg = await api.snapshot(SubagentRegistryDoc, api.conversationId, context)
      const subagents = Object.values(reg?.agents ?? {}).map((entry) => {
        const item: Record<string, string | number> = {
          name: entry.name,
          conversationId: Number(entry.conversationId),
          status: entry.status,
        }
        if (entry.preset !== null) item.preset = entry.preset
        if (entry.completedTurns !== undefined) item.completedTurns = entry.completedTurns
        if (entry.lastOutcome?.status) item.lastStatus = entry.lastOutcome.status
        if (entry.lastOutcome?.reason) item.lastReason = entry.lastOutcome.reason
        if (entry.lastOutcome?.answerPreview) item.lastAnswer = entry.lastOutcome.answerPreview
        return item
      })
      return {
        output: [{ type: 'text', text: JSON.stringify(subagents) }],
        details: { subagents },
        structuredOutput: { subagents },
      }
    },
  })
}
