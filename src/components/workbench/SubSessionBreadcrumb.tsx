import { ArrowLeft } from '@/lib/icons'
import { Show } from 'solid-js'
import type { ParentStackEntry } from '../../hooks/sessionNavigation'

export interface SubSessionBreadcrumbProps {
  parentStack: ParentStackEntry[]
  onPopToParent: () => void
}

export function SubSessionBreadcrumb(props: SubSessionBreadcrumbProps) {
  return (
    <nav
      class="sub-session-breadcrumb"
      data-component="sub-session-breadcrumb"
      data-has-parent={props.parentStack.length > 0 || undefined}
    >
      <button
        type="button"
        class="sub-session-breadcrumb-back"
        data-slot="sub-session-breadcrumb-back"
        disabled={props.parentStack.length === 0}
        title={
          props.parentStack.length === 0
            ? 'Sub-session — no parent in stack'
            : 'Back to parent session'
        }
        onClick={() => props.onPopToParent()}
      >
        <ArrowLeft size={12} />
        <span data-slot="sub-session-breadcrumb-label">
          <Show when={props.parentStack.length > 0} fallback={<>Sub-session</>}>
            Back to {props.parentStack.at(-1)?.name ?? 'parent'}
          </Show>
        </span>
      </button>
      <span data-slot="sub-session-breadcrumb-tag" class="sub-session-breadcrumb-tag">
        sub-session
      </span>
    </nav>
  )
}
