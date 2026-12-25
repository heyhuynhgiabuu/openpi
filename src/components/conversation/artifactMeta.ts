import { z } from 'zod'
import type { Message, ToolCard } from '../../types/session'

export const publishedMetaSchema = z.object({
  artifactId: z.string().min(1),
  title: z.string().min(1),
  version: z.number().int().positive(),
})

export type PublishedArtifactMeta = z.infer<typeof publishedMetaSchema>

export function extractArtifactMeta(card: ToolCard): PublishedArtifactMeta | null {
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

/** Returns published artifacts from a message stream, deduplicated by `artifactId` (latest version wins). */
export function extractArtifactsFromMessages(
  messages: readonly Message[]
): PublishedArtifactMeta[] {
  const byId = new Map<string, PublishedArtifactMeta>()
  for (const msg of messages) {
    if (msg.role !== 'assistant') continue
    for (const card of msg.toolCards) {
      const meta = extractArtifactMeta(card)
      if (!meta) continue
      const existing = byId.get(meta.artifactId)
      if (!existing || meta.version >= existing.version) {
        byId.set(meta.artifactId, meta)
      }
    }
  }
  return [...byId.values()]
}
