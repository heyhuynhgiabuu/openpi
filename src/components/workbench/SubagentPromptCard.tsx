import { ChevronRight } from '@/lib/icons'
import { createSignal, createTrackedEffect } from 'solid-js'
import { attachBottomScrollFade, updateBottomScrollFade } from '../../lib/scrollFade'
import { MarkdownContent } from '../conversation/MarkdownContent'

export interface SubagentPromptCardProps {
  text: string
  onFileClick?: (relPath: string) => void
}

/**
 * Collapsible parent-delegated prompt disclosure inside `SubagentInspectorTab`
 * (modeled on Antigravity's bounded `Message from Parent Agent ⌄` with soft bottom fade).
 */
export function SubagentPromptCard(props: SubagentPromptCardProps) {
  const [bodyEl, setBodyEl] = createSignal<HTMLDivElement | undefined>(undefined)

  createTrackedEffect(() => {
    const el = bodyEl()
    void props.text
    if (!el) return
    return attachBottomScrollFade(el)
  })

  return (
    <details class="subagent-parent-prompt" open onToggle={() => updateBottomScrollFade(bodyEl())}>
      <summary class="subagent-parent-prompt-summary">
        <span class="subagent-parent-prompt-label">Message from Parent Agent</span>
        <ChevronRight size={13} class="subagent-parent-prompt-chevron" aria-hidden="true" />
      </summary>
      <div ref={setBodyEl} class="subagent-parent-prompt-body">
        <MarkdownContent text={props.text} onFileClick={props.onFileClick} />
      </div>
    </details>
  )
}
