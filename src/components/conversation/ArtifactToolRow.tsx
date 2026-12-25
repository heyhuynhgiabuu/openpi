import { createSignal, Show, type Component } from 'solid-js'
import type { ToolCard } from '../../types/session'
import { ArtifactPreview } from '../ArtifactPreview'
import { extractArtifactMeta } from './artifactMeta'
import { GenericToolRow } from './GenericToolRow'

export interface ArtifactToolRowProps {
  card: ToolCard
  shimmerActive: boolean
}

export const ArtifactToolRow: Component<ArtifactToolRowProps> = (props) => {
  const [open, setOpen] = createSignal(false)
  const meta = () => extractArtifactMeta(props.card)

  return (
    <Show
      when={meta()}
      fallback={<GenericToolRow card={props.card} shimmerActive={props.shimmerActive} />}
    >
      {(info) => (
        <div class="rounded-lg border border-border bg-surface-elevated p-2.5 text-xs">
          <div class="flex items-center justify-between gap-2">
            <div class="min-w-0 truncate">
              <span class="font-medium text-foreground">{info().title}</span>
              <span class="ml-2 text-muted-foreground">v{info().version} · Sandboxed artifact</span>
            </div>
            <button
              type="button"
              class="fv-html-reload-btn shrink-0"
              onClick={() => setOpen((prev) => !prev)}
            >
              {open() ? 'Hide' : 'Open artifact'}
            </button>
          </div>
          <Show when={open()}>
            <div class="mt-2 h-96 overflow-hidden rounded border border-border">
              <ArtifactPreview artifactId={info().artifactId} onClose={() => setOpen(false)} />
            </div>
          </Show>
        </div>
      )}
    </Show>
  )
}
