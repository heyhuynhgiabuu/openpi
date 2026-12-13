/** Action bar shown above raw previews of `openpi:` plan / walkthrough artifact docs. */
import { createMemo, Show } from 'solid-js'
import type { ArtifactDocument } from '../lib/ipc'

export interface ArtifactReviewBarProps {
  /** Matching artifact doc for the previewed path; `null` renders nothing. */
  doc: ArtifactDocument | null
  isStreaming: boolean
  hasComments: boolean
  /** Sends prompt text through the normal composer pipeline (line comments are prefixed). */
  onSendPrompt: (text: string) => void
}

export function ArtifactReviewBar(props: ArtifactReviewBarProps) {
  const isPlan = createMemo(() => props.doc?.kind === 'plan')
  const label = createMemo(() =>
    isPlan() ? `Plan${props.doc?.status ? ` · ${props.doc.status}` : ''}` : 'Walkthrough'
  )
  const hint = createMemo(() =>
    isPlan()
      ? 'Click gutter lines to attach comments, then proceed or send feedback.'
      : 'Click gutter lines to attach comments, then send feedback.'
  )
  const feedbackText = createMemo(() =>
    isPlan()
      ? `Revise the plan in \`${props.doc?.relPath}\` per these comments, then end your turn.`
      : `Address these comments on the walkthrough in \`${props.doc?.relPath}\`.`
  )
  const send = (text: string) => {
    if (!props.isStreaming) props.onSendPrompt(text)
  }

  return (
    <Show when={props.doc}>
      <div class="fv-artifact-bar" data-artifact-kind={props.doc?.kind}>
        <span class="fv-artifact-bar-label">{label()}</span>
        <span class="fv-artifact-bar-hint">{hint()}</span>
        <button
          type="button"
          class="fv-artifact-btn fv-artifact-btn--feedback"
          disabled={props.isStreaming || !props.hasComments}
          title={
            props.hasComments ? 'Send your line comments to the agent' : 'Add a line comment first'
          }
          onClick={() => send(feedbackText())}
        >
          Send feedback
        </button>
        <Show when={isPlan()}>
          <button
            type="button"
            class="fv-artifact-btn fv-artifact-btn--primary"
            disabled={props.isStreaming}
            title="Tell the agent to proceed with this plan"
            onClick={() => send(`Proceed with the plan in \`${props.doc?.relPath}\`.`)}
          >
            Proceed
          </button>
        </Show>
      </div>
    </Show>
  )
}
