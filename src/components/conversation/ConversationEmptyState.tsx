import { Clock3, FolderOpen, GitBranch } from '@/lib/icons'
import type { Component } from 'solid-js'
import { OpenPiLogo } from '../ui/logo'
import { formatRelativeTime } from './conversationPaneHelpers'

export interface ConversationEmptyStateProps {
  workspacePath: string
  branchLabel: string
  lastModifiedAt: string | null | undefined
  onOpenWorkspace?: () => void
}

export const ConversationEmptyState: Component<ConversationEmptyStateProps> = (props) => {
  return (
    <div class="empty-conversation">
      <section class="empty-session-hero" aria-label="New session workspace summary">
        <span class="empty-session-logo-frame" aria-hidden="true">
          <OpenPiLogo class="empty-state-logo" aria-hidden="true" />
        </span>
        <h1 class="empty-session-title">Build anything your way</h1>
        <button
          type="button"
          class="empty-session-path-btn"
          onClick={props.onOpenWorkspace}
          title={`Change workspace: ${props.workspacePath}`}
        >
          <FolderOpen size={14} />
          <span>{props.workspacePath}</span>
        </button>
        <div class="empty-session-meta">
          <div class="empty-session-meta-row">
            <GitBranch size={14} aria-hidden="true" />
            <span>{props.branchLabel}</span>
          </div>
          <div class="empty-session-meta-row">
            <Clock3 size={14} aria-hidden="true" />
            <span>
              Last modified <strong>{formatRelativeTime(props.lastModifiedAt)}</strong>
            </span>
          </div>
        </div>
      </section>
    </div>
  )
}
