import { Command, FileText, MessageCircle } from '@/lib/icons'
import { FileIcon } from '../lib/fileIcons'
import type { FffFileResult, SessionListItem } from '../lib/ipc'
import { formatKeyLabel } from '../lib/keybindings'
import { formatRelativeTime } from '../lib/sessionView'

export type PaletteCommand = {
  id: string
  label: string
  description: string
  keys: string
  run: () => void
}

export type PaletteResult =
  | {
      kind: 'command'
      id: string
      label: string
      description: string
      keys: string
      run: () => void
    }
  | {
      kind: 'file'
      id: string
      file: FffFileResult
      run: () => void
    }
  | {
      kind: 'session'
      id: string
      session: SessionListItem
      snippet?: string
      run: () => void
    }

export type PaletteSection = {
  label: string
  items: PaletteResult[]
}

function searchable(value: string | null | undefined): string {
  return (value ?? '').toLowerCase()
}

export function commandMatches(command: PaletteCommand, query: string): boolean {
  if (!query) return true
  const haystack = [command.label, command.description, command.id, command.keys]
    .join(' ')
    .toLowerCase()
  return haystack.includes(query)
}

export function sessionMatches(session: SessionListItem, query: string): boolean {
  if (!query) return false
  return [
    session.title,
    session.firstMessage,
    session.workspaceName,
    session.cwd,
    session.lastModel,
  ].some((value) => searchable(value).includes(query))
}

function sessionSubtitle(session: SessionListItem): string {
  const model = session.lastModel ? ` · ${session.lastModel}` : ''
  return `${session.workspaceName}${model}`
}

export function PaletteItem(props: { item: PaletteResult }) {
  return (
    <>
      <span class="cpal-item-icon">
        {props.item.kind === 'file' ? (
          <FileIcon name={props.item.file.fileName} size={14} />
        ) : props.item.kind === 'session' ? (
          <MessageCircle size={14} />
        ) : (
          <Command size={14} />
        )}
      </span>

      <span class="cpal-item-main">
        {props.item.kind === 'command' ? (
          <>
            <span class="cpal-item-title">{props.item.label}</span>
            <span class="cpal-item-subtitle">{props.item.description}</span>
          </>
        ) : props.item.kind === 'file' ? (
          <>
            <span class="cpal-item-title">{props.item.file.fileName}</span>
            <span class="cpal-item-subtitle">{props.item.file.dir}</span>
          </>
        ) : (
          <>
            <span class="cpal-item-title">{props.item.session.title}</span>
            <span class="cpal-item-subtitle">
              {props.item.snippet ?? sessionSubtitle(props.item.session)}
            </span>
          </>
        )}
      </span>

      <span class="cpal-item-meta">
        {props.item.kind === 'command' ? (
          <kbd>{formatKeyLabel(props.item.keys)}</kbd>
        ) : props.item.kind === 'session' ? (
          formatRelativeTime(props.item.session.updatedAt)
        ) : (
          <FileText size={12} />
        )}
      </span>
    </>
  )
}
