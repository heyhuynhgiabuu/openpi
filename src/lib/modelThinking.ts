import type { ModelInfo } from './ipc'

export type ModelThinkingValue =
  | 'inherit'
  | { provider: string; modelId: string; thinkingLevel?: string }
  | null

const DEFAULT_THINKING_LEVELS = ['off', 'low', 'medium', 'high'] as const

export function formatThinkingLabel(level: string | undefined): string {
  switch (level) {
    case 'off':
      return 'Off'
    case 'minimal':
      return 'Minimal'
    case 'low':
      return 'Low'
    case 'medium':
      return 'Medium'
    case 'high':
      return 'High'
    case 'xhigh':
      return 'Extra High'
    case 'max':
      return 'Max'
    default:
      return level ? level.charAt(0).toUpperCase() + level.slice(1) : ''
  }
}

export function levelsForModel(model: ModelInfo): readonly string[] {
  if (model.thinkingLevels && model.thinkingLevels.length > 0) return model.thinkingLevels
  return model.reasoning ? DEFAULT_THINKING_LEVELS : ['off']
}

export function defaultLevelForModel(model: ModelInfo, preferred?: string): string {
  const levels = levelsForModel(model)
  if (preferred && levels.includes(preferred)) return preferred
  if (levels.includes('medium')) return 'medium'
  if (levels.includes('high')) return 'high'
  return levels[0] ?? 'off'
}
