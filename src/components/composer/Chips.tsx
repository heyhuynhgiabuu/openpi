import {
  AlertTriangle,
  BookOpen,
  Bot,
  Globe,
  MessageSquare,
  Terminal,
  TextQuote,
} from '@/lib/icons'
import type { Component } from 'solid-js'
import { Show } from 'solid-js'
import { FileIcon } from '../../lib/fileIcons'
import type { BrowserConsoleItem, BrowserSelectionItem } from '../../lib/browserContext'
import type { BrowserElementItem } from '../../lib/browserElements'
import type { FileLineComment } from '../../lib/fileLineComments'
import { formatCompactLineRange } from '../../lib/fileLineComments'
import type { AttachedImage } from '../../lib/attachedImages'
import type { SkillItem } from '../../lib/ipc'
import type { TerminalSelectionItem } from '../../lib/terminalSelection'

type FileChipProps = { relPath: string; onRemove: () => void }

export const FileChip: Component<FileChipProps> = (props) => {
  const parts = props.relPath.split('/')
  const name = parts.pop() ?? props.relPath

  return (
    <span class="ctx-chip" title={props.relPath}>
      <span class="ctx-chip-icon">
        <FileIcon name={name} size={11} />
      </span>
      <span class="ctx-chip-name">{name}</span>
      <button
        type="button"
        class="ctx-chip-remove"
        onClick={props.onRemove}
        tabindex={-1}
        aria-label={`Remove ${name}`}
      >
        ×
      </button>
    </span>
  )
}

type LineCommentChipProps = { comment: FileLineComment; onRemove: () => void }

export const LineCommentChip: Component<LineCommentChipProps> = (props) => {
  const parts = props.comment.path.split('/')
  const name = parts.pop() ?? props.comment.path
  const range = () => formatCompactLineRange(props.comment.startLine, props.comment.endLine)
  const commentPreview = () => props.comment.comment.replace(/\s+/g, ' ').trim()

  return (
    <span
      class="ctx-chip line-comment-chip"
      title={`${props.comment.path}:${range()} — ${commentPreview()}`}
    >
      <span class="ctx-chip-icon">
        <MessageSquare size={11} />
      </span>
      <span class="line-comment-chip-meta">{`${name}:${range()}`}</span>
      <span class="line-comment-chip-text">{commentPreview()}</span>
      <button
        type="button"
        class="ctx-chip-remove"
        onClick={props.onRemove}
        tabindex={-1}
        aria-label={`Remove comment on ${name} ${range()}`}
      >
        ×
      </button>
    </span>
  )
}

type BrowserElementChipProps = { element: BrowserElementItem; onRemove: () => void }

export const BrowserElementChip: Component<BrowserElementChipProps> = (props) => (
  <span class="ctx-chip" title={`${props.element.url} — ${props.element.selector}`}>
    <span class="ctx-chip-icon">
      <Globe size={11} />
    </span>
    <span class="ctx-chip-name">{`<${props.element.tag}> ${props.element.selector}`}</span>
    <button
      type="button"
      class="ctx-chip-remove"
      onClick={props.onRemove}
      tabindex={-1}
      aria-label={`Remove element ${props.element.selector}`}
    >
      ×
    </button>
  </span>
)

interface BrowserSelectionChipProps {
  selection: BrowserSelectionItem
  onRemove: () => void
}

export const BrowserSelectionChip: Component<BrowserSelectionChipProps> = (props) => {
  const preview = () => `"${props.selection.text.replace(/\s+/g, ' ').trim().slice(0, 40)}"`
  return (
    <span class="ctx-chip" title={`${props.selection.url} — ${preview()}`}>
      <span class="ctx-chip-icon">
        <TextQuote size={11} />
      </span>
      <span class="ctx-chip-name">{preview()}</span>
      <button
        type="button"
        class="ctx-chip-remove"
        onClick={props.onRemove}
        tabindex={-1}
        aria-label="Remove selection"
      >
        ×
      </button>
    </span>
  )
}

interface BrowserConsoleChipProps {
  item: BrowserConsoleItem
  onRemove: () => void
}

export const BrowserConsoleChip: Component<BrowserConsoleChipProps> = (props) => (
  <span class="ctx-chip" title="Browser console errors and warnings">
    <span class="ctx-chip-icon">
      <AlertTriangle size={11} />
    </span>
    <span class="ctx-chip-name">{`Console · ${props.item.entries.length} errors`}</span>
    <button
      type="button"
      class="ctx-chip-remove"
      onClick={props.onRemove}
      tabindex={-1}
      aria-label="Remove console errors"
    >
      ×
    </button>
  </span>
)

interface ImageChipProps {
  image: AttachedImage
  onRemove: () => void
}

export const ImageChip: Component<ImageChipProps> = (props) => (
  <span class="ctx-chip image-chip" title={props.image.name}>
    {/* aria-hidden: the name renders beside the thumbnail, so alt text would duplicate it */}
    <img
      class="ctx-chip-thumb"
      src={`data:${props.image.mimeType};base64,${props.image.data}`}
      alt=""
      aria-hidden="true"
    />
    <span class="ctx-chip-name">{props.image.name}</span>
    <button
      type="button"
      class="ctx-chip-remove"
      onClick={props.onRemove}
      tabindex={-1}
      aria-label={`Remove ${props.image.name}`}
    >
      ×
    </button>
  </span>
)

type AgentChipProps = {
  name: string
  description: string
  source?: 'bundled' | 'user' | 'project'
  readonly?: boolean
  onRemove: () => void
}

export const AgentChip: Component<AgentChipProps> = (props) => {
  const scope = () => (props.source === 'user' ? 'global' : props.source)
  const title = () => {
    const parts = [props.description.replace(/^PROACTIVE\s+—\s*/, '')]
    if (scope()) parts.push(`source: ${scope()}`)
    if (props.readonly) parts.push('read-only (mutating tools denied by pi-task)')
    return parts.join(' · ')
  }
  return (
    <span class="ctx-chip ctx-chip--agent" title={title()}>
      <span class="ctx-chip-icon ctx-chip-icon--agent">
        <Bot size={10} strokeWidth={2.5} />
      </span>
      <span class="ctx-chip-name">{props.name.charAt(0).toUpperCase() + props.name.slice(1)}</span>
      <Show when={props.readonly}>
        <span class="ctx-chip-scope">read-only</span>
      </Show>
      <button
        type="button"
        class="ctx-chip-remove"
        onClick={props.onRemove}
        tabindex={-1}
        aria-label={`Remove @${props.name}`}
      >
        ×
      </button>
    </span>
  )
}

type SkillChipProps = { skill: SkillItem; onRemove: () => void }

export const SkillChip: Component<SkillChipProps> = (props) => {
  return (
    <span class="ctx-chip skill-chip" title={props.skill.description}>
      <span class="ctx-chip-icon">
        <BookOpen size={11} />
      </span>
      <span class="ctx-chip-name">{props.skill.name}</span>
      <button
        type="button"
        class="ctx-chip-remove"
        onClick={props.onRemove}
        tabindex={-1}
        aria-label={`Remove skill ${props.skill.name}`}
      >
        ×
      </button>
    </span>
  )
}

interface TerminalSelectionChipProps {
  selection: TerminalSelectionItem
  onRemove: () => void
}

export const TerminalSelectionChip: Component<TerminalSelectionChipProps> = (props) => {
  const lines = () => props.selection.text.split('\n').filter((line) => line.trim().length > 0)
  const preview = () => {
    const first = (lines()[0] ?? props.selection.text).replace(/\s+/g, ' ').trim()
    const clipped = first.length > 38 ? `${first.slice(0, 38)}…` : first
    return lines().length > 1 ? `${clipped} (+${lines().length - 1}L)` : clipped
  }
  const title = () => {
    const header = props.selection.label
      ? `${props.selection.label} (${props.selection.cwd})`
      : props.selection.cwd
    return `${header} — ${preview()}`
  }

  return (
    <span class="ctx-chip terminal-selection-chip" title={title()}>
      <span class="ctx-chip-icon">
        <Terminal size={11} />
      </span>
      <span class="ctx-chip-name">{preview()}</span>
      <button
        type="button"
        class="ctx-chip-remove"
        onClick={props.onRemove}
        tabindex={-1}
        aria-label="Remove terminal selection"
      >
        ×
      </button>
    </span>
  )
}
