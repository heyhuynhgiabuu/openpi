import type { DiffLineAnnotation } from '@pierre/diffs'
import { createMemo, For, Show } from 'solid-js'
import type { ReviewLineAnnotationMeta } from '../../hooks/useReviewLineComments'
import { ReviewLineCommentAnnotation } from './ReviewLineCommentAnnotation'
import { ReviewLineCommentChip } from './ReviewLineCommentChip'
import { lineRangeLabel } from './reviewCardHelpers'

export function ReviewAnnotationList(props: {
  annotations: DiffLineAnnotation<ReviewLineAnnotationMeta>[]
  metaByLine: ReturnType<typeof createMemo<Map<string, ReviewLineAnnotationMeta>>>
  onSaveDraft: (text: string) => void
  onCancelDraft: () => void
  onRemoveComment: (id: string) => void
}) {
  // Dedupe annotations to one card per meta key
  const unique = createMemo(() => {
    const seen = new Set<string>()
    const out: ReviewLineAnnotationMeta[] = []
    for (const a of props.annotations) {
      if (seen.has(a.metadata.key)) continue
      seen.add(a.metadata.key)
      out.push(a.metadata)
    }
    return out
  })

  return (
    <div class="review-line-annotation-list" hidden={unique().length === 0}>
      <Show when={unique().length > 0}>
        <For each={unique()}>
          {(meta) => {
            if (meta.kind === 'draft') {
              return (
                <ReviewLineCommentAnnotation
                  comment=""
                  side={meta.range.side === 'deletions' ? 'deletions' : 'additions'}
                  lineLabel={lineRangeLabel(meta.range)}
                  preview={meta.preview}
                  onSave={(text) => props.onSaveDraft(text)}
                  onCancel={() => props.onCancelDraft()}
                />
              )
            }
            return (
              <ReviewLineCommentChip
                comment={{
                  id: meta.comment.id,
                  path: '',
                  startLine: meta.comment.selection.start,
                  endLine: meta.comment.selection.end,
                  side: meta.comment.selection.side === 'deletions' ? 'deletions' : 'additions',
                  source: 'review',
                  snippet: meta.comment.preview ?? '',
                  comment: meta.comment.text,
                }}
                onRemove={(id) => props.onRemoveComment(id)}
              />
            )
          }}
        </For>
      </Show>
    </div>
  )
}
