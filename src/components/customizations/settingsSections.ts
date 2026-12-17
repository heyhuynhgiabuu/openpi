import type { SettingSection } from './settingsHelpers'
import { EXTRA_SECTIONS } from './settingsSectionsExtra'

const CORE_SECTIONS: SettingSection[] = [
  {
    id: 'model',
    label: 'Model & Thinking',
    fields: [
      {
        key: 'defaultProvider',
        type: 'string',
        label: 'Default Provider',
        description: 'Provider used for new sessions, e.g. "anthropic" or "openai"',
        placeholder: 'anthropic',
        default: '',
      },
      {
        key: 'defaultModel',
        type: 'string',
        label: 'Default Model',
        description: 'Model ID used for new sessions',
        placeholder: 'claude-sonnet-4-20250514',
        default: '',
      },
      {
        key: 'defaultThinkingLevel',
        type: 'select',
        label: 'Default Thinking Level',
        description: 'Thinking depth applied when starting a session',
        options: ['', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
        default: '',
      },
    ],
  },
  {
    id: 'compaction',
    label: 'Compaction',
    fields: [
      {
        key: 'compaction.enabled',
        type: 'boolean',
        label: 'Auto-Compaction',
        description: 'Automatically compress context when approaching token limits',
        default: true,
      },
      {
        key: 'compaction.reserveTokens',
        type: 'number',
        label: 'Reserve Tokens',
        description:
          'Free context tokens below which auto-compaction starts. It does not limit summary length.',
        default: 16384,
        min: 512,
        max: 131072,
        step: 512,
      },
      {
        key: 'compaction.keepRecentTokens',
        type: 'number',
        label: 'Keep Recent Tokens',
        description: 'Most-recent tokens to keep uncompacted',
        default: 20000,
        min: 1024,
        max: 131072,
        step: 512,
      },
    ],
  },
  {
    id: 'retry',
    label: 'Retry',
    fields: [
      {
        key: 'retry.enabled',
        type: 'boolean',
        label: 'Auto-Retry',
        description: 'Automatically retry on transient agent errors',
        default: true,
      },
      {
        key: 'retry.maxRetries',
        type: 'number',
        label: 'Max Retries',
        description: 'Maximum number of agent-level retry attempts',
        default: 3,
        min: 0,
        max: 20,
      },
      {
        key: 'retry.baseDelayMs',
        type: 'number',
        label: 'Base Delay (ms)',
        description: 'Starting delay for exponential backoff between retries',
        default: 2000,
        min: 100,
        max: 30000,
        step: 100,
      },
      {
        key: 'retry.provider.timeoutMs',
        type: 'number',
        label: 'Provider Timeout (ms)',
        description: 'Per-request timeout for provider calls',
        default: 3600000,
        min: 1000,
        max: 3600000,
        step: 1000,
      },
      {
        key: 'retry.provider.maxRetries',
        type: 'number',
        label: 'Provider Retries',
        description: 'Provider/SDK-level retry attempts',
        default: 0,
        min: 0,
        max: 20,
      },
      {
        key: 'retry.provider.maxRetryDelayMs',
        type: 'number',
        label: 'Max Retry Delay (ms)',
        description: 'Cap on server-requested retry delays — set 0 to disable',
        default: 60000,
        min: 0,
        max: 3600000,
        step: 1000,
      },
    ],
  },
  {
    id: 'delivery',
    label: 'Message Delivery',
    fields: [
      {
        key: 'steeringMode',
        type: 'select',
        label: 'Steering Mode',
        description: 'How steering messages are dispatched while the agent is running',
        options: ['one-at-a-time', 'all'],
        default: 'one-at-a-time',
      },
      {
        key: 'followUpMode',
        type: 'select',
        label: 'Follow-Up Mode',
        description: 'How follow-up messages are sent after the agent stops',
        options: ['one-at-a-time', 'all'],
        default: 'one-at-a-time',
      },
      {
        key: 'transport',
        type: 'select',
        label: 'Transport',
        description: 'Preferred transport for providers that support multiple options',
        options: ['sse', 'websocket', 'auto'],
        default: 'sse',
      },
    ],
  },
  {
    id: 'tools',
    label: 'Tools',
    fields: [
      {
        key: 'defaultTools',
        type: 'string-array',
        label: 'Default Startup Tools',
        description:
          'Built-in tools enabled at session start: read, bash, edit, write, grep, find, ls (powershell on Windows). Empty = Pi defaults (read, bash, edit, write). Extension/custom tools are always kept.',
        placeholder: 'read',
      },
    ],
  },
  {
    id: 'projectTrust',
    label: 'Project Trust',
    fields: [
      {
        key: 'defaultProjectTrust',
        type: 'select',
        label: 'Default Trust Policy',
        description:
          'How to handle project-local resources when there is no saved trust decision for the current workspace.',
        options: ['ask', 'always', 'never'],
        default: 'ask',
      },
    ],
  },
]

export const SECTIONS: SettingSection[] = [...CORE_SECTIONS, ...EXTRA_SECTIONS]

export interface SettingsPaneProps {
  hasCwd: boolean
  onError: (message: string) => void
}
