import { z } from 'zod'

export const agentRuntimeSchema = z.enum(['durable', 'sdk'])

export type AgentRuntime = z.infer<typeof agentRuntimeSchema>

export const RUNTIME_PREF_KEY = 'agent.runtime'

export const DEFAULT_AGENT_RUNTIME: AgentRuntime = 'durable'

export interface AgentRuntimeOption {
  value: AgentRuntime
  label: string
}

export const AGENT_RUNTIME_OPTIONS: readonly AgentRuntimeOption[] = [
  { value: 'durable', label: 'Durable (default)' },
  { value: 'sdk', label: 'Pi SDK (legacy)' },
] as const

export function parseAgentRuntime(raw: string | null | undefined): AgentRuntime {
  if (!raw) return DEFAULT_AGENT_RUNTIME
  const parsed = agentRuntimeSchema.safeParse(raw)
  return parsed.success ? parsed.data : DEFAULT_AGENT_RUNTIME
}

export async function loadAgentRuntime(): Promise<AgentRuntime> {
  const raw = await window.openpi.getPref(RUNTIME_PREF_KEY)
  return parseAgentRuntime(raw)
}
