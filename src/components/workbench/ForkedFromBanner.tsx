import { GitFork } from '@/lib/icons'
import { Show } from 'solid-js'

export interface ForkedFromInfo {
  parentSessionPath: string
  parentTitle: string | null
  available: boolean
  archived: boolean
}

export function deriveForkedFromInfo(input: {
  isSubSession: boolean
  ready: {
    parentSessionPath?: string | null
    parentSessionTitle?: string | null
    parentSessionAvailable?: boolean
    parentSessionArchived?: boolean
  } | null
  sessions: ReadonlyArray<{ path: string; title?: string | null }>
}): ForkedFromInfo | null {
  if (input.isSubSession) return null
  const parentPath = input.ready?.parentSessionPath
  if (!parentPath) return null
  const liveTitle = input.sessions.find((s) => s.path === parentPath)?.title
  return {
    parentSessionPath: parentPath,
    parentTitle: liveTitle ?? input.ready?.parentSessionTitle ?? null,
    available: Boolean(input.ready?.parentSessionAvailable),
    archived: Boolean(input.ready?.parentSessionArchived),
  }
}

export interface ForkedFromBannerProps {
  info: ForkedFromInfo
  onOpenParent: (path: string) => void
}

export function ForkedFromBanner(props: ForkedFromBannerProps) {
  const unavailableLabel = () => {
    if (props.info.archived) {
      return `${props.info.parentTitle || 'Parent session'} (archived)`
    }
    return props.info.parentTitle ? `${props.info.parentTitle} (deleted)` : 'deleted session'
  }

  return (
    <nav class="forked-from-banner" aria-label="Fork lineage">
      <GitFork size={12} class="forked-from-banner-icon" aria-hidden="true" />
      <span class="forked-from-banner-prefix">Forked from</span>
      <Show
        when={props.info.available}
        fallback={<span class="forked-from-banner-muted">{unavailableLabel()}</span>}
      >
        <button
          type="button"
          class="forked-from-banner-link"
          onClick={() => props.onOpenParent(props.info.parentSessionPath)}
          title={props.info.parentTitle || 'Parent session'}
        >
          {props.info.parentTitle || 'Parent session'}
        </button>
      </Show>
    </nav>
  )
}
