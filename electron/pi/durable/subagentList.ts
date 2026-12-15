import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable'
import { obj } from '@earendil-works/pi-schema'
import { listOutput, SubagentRegistryDoc } from './subagentControl'

export function createSubagentListTool(): ToolRegistration {
  return defineTool({
    name: 'subagent_list',
    description: 'List background subagents spawned in this conversation.',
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
