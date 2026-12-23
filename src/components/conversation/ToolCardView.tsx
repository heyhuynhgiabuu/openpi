import type { Component } from 'solid-js'
import type { DisplayPreferences } from '../../lib/displayPreferences'
import type { ToolCard } from '../../types/session'
import { ArtifactToolRow } from './ArtifactToolRow'
import { EditToolRow } from './EditToolRow'
import { FileToolRow } from './FileToolRow'
import { GenericToolRow } from './GenericToolRow'
import { SearchToolRow } from './SearchToolRow'
import { ShellToolRow } from './ShellToolRow'
import { SubagentToolRow } from './SubagentToolRow'
import { TaskToolRow } from './TaskToolRow'
import { WebToolRow } from './WebToolRow'

const SHELL_TOOLS = new Set(['bash', 'sh', 'computer_bash', 'run_command'])
const EDIT_TOOLS = new Set(['edit', 'multiedit', 'write', 'patch', 'apply_patch'])
const FILE_TOOLS = new Set(['read'])
const SEARCH_TOOLS = new Set(['grep', 'find', 'glob', 'ls', 'list_dir'])
const WEB_TOOLS = new Set(['web_fetch', 'web_search'])
const ARTIFACT_TOOLS = new Set(['artifact_publish', 'artifact_list', 'artifact_get'])
const TASK_TOOLS = new Set(['task'])
const SUBAGENT_TOOLS = new Set([
  'subagent',
  'subagent_run',
  'subagent_spawn',
  'subagent_message',
  'subagent_stop',
  'subagent_list',
])

export function isSubagentToolName(name: string): boolean {
  return SUBAGENT_TOOLS.has(name.toLowerCase())
}

export interface ToolCardViewProps {
  card: ToolCard
  onFileClick?: (relativePath: string) => void
  onOpenDiff?: (relativePath: string) => void
  onOpenSubSession?: (taskId: string | null) => void
  onCancelTask?: (taskId: string) => Promise<void>
  resolveTaskId?: (card: ToolCard) => string | null
  resolveTaskStatus?: (taskId: string | null) => 'running' | 'done' | 'error' | null
  displayPreferences: DisplayPreferences
  shimmerActive: boolean
}

export const ToolCardView: Component<ToolCardViewProps> = (props) => {
  const shimmerClass = () => `tool-shimmer-scope${props.shimmerActive ? ' is-tool-shimmering' : ''}`

  if (SHELL_TOOLS.has(props.card.toolName))
    return (
      <div class={shimmerClass()}>
        <ShellToolRow
          card={props.card}
          shimmerActive={props.shimmerActive}
          displayPreferences={props.displayPreferences}
        />
      </div>
    )
  if (EDIT_TOOLS.has(props.card.toolName)) {
    return (
      <div class={shimmerClass()}>
        <EditToolRow
          card={props.card}
          shimmerActive={props.shimmerActive}
          onFileClick={props.onFileClick}
          onOpenDiff={props.onOpenDiff}
          displayPreferences={props.displayPreferences}
        />
      </div>
    )
  }
  if (SUBAGENT_TOOLS.has(props.card.toolName)) {
    return (
      <div class={shimmerClass()}>
        <SubagentToolRow
          card={props.card}
          onOpenSubSession={props.onOpenSubSession}
          onCancelTask={props.onCancelTask}
        />
      </div>
    )
  }
  if (TASK_TOOLS.has(props.card.toolName)) {
    return (
      <div class={shimmerClass()}>
        <TaskToolRow
          card={props.card}
          onOpenSubSession={props.onOpenSubSession}
          onCancelTask={props.onCancelTask}
          resolveTaskId={props.resolveTaskId}
          resolveTaskStatus={props.resolveTaskStatus}
        />
      </div>
    )
  }
  if (FILE_TOOLS.has(props.card.toolName)) {
    return (
      <div class={shimmerClass()}>
        <FileToolRow
          card={props.card}
          shimmerActive={props.shimmerActive}
          onFileClick={props.onFileClick}
        />
      </div>
    )
  }
  if (ARTIFACT_TOOLS.has(props.card.toolName)) {
    return (
      <div class={shimmerClass()}>
        <ArtifactToolRow card={props.card} shimmerActive={props.shimmerActive} />
      </div>
    )
  }
  if (WEB_TOOLS.has(props.card.toolName)) {
    return (
      <div class={shimmerClass()}>
        <WebToolRow card={props.card} shimmerActive={props.shimmerActive} />
      </div>
    )
  }
  if (SEARCH_TOOLS.has(props.card.toolName)) {
    return (
      <div class={shimmerClass()}>
        <SearchToolRow card={props.card} shimmerActive={props.shimmerActive} />
      </div>
    )
  }
  return (
    <div class={shimmerClass()}>
      <GenericToolRow card={props.card} shimmerActive={props.shimmerActive} />
    </div>
  )
}
