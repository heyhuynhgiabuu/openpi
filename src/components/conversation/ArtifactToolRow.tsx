import { createSignal, Show, type Component } from 'solid-js'
import { z } from 'zod'
import type { ToolCard } from '../../types/session'
import { ArtifactPreview } from '../ArtifactPreview'
import { GenericToolRow } from './GenericToolRow'

const publishedMetaSchema = z.object({
  artifactId: z.string().min(1),
  title: z.string().min(1),
  version: z.number().int().positive(),
})

function extractArtifactMeta(card: ToolCard): z.infer<typeof publishedMetaSchema> | null {
  if (card.isError || card.toolName !== 'artifact_publish') return null
  const detailsParsed = publishedMetaSchema.safeParse(card.details)
  if (detailsParsed.success) return detailsParsed.data
  const outputMatch = /\(id:\s*([A-Za-z0-9_-]{8,64}),\s*v(\d+)\)/.exec(card.output ?? '')
  const titleMatch = /"([^"]{1,120})"/.exec(card.output ?? '')
  if (!outputMatch || !titleMatch) return null
  const version = Number(outputMatch[2])
  if (!Number.isInteger(version) || version <= 0) return null
  return { artifactId: outputMatch[1], title: titleMatch[1], version }
}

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
