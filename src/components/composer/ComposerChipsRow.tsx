import { type Component, For, Show } from 'solid-js'
import type { AttachedImage } from '../../lib/attachedImages'
import type { FileLineComment } from '../../lib/fileLineComments'
import type { SkillItem } from '../../lib/ipc'
import { removeTerminalSelection, terminalSelections } from '../../lib/terminalSelection'
import {
  AgentChip,
  FileChip,
  ImageChip,
  LineCommentChip,
  SkillChip,
  TerminalSelectionChip,
} from './Chips'
import type { AgentMentionOption } from './useComposerPickers'

export interface ComposerChipsRowProps {
  agentMentions: AgentMentionOption[]
  loadedSkills: SkillItem[]
  attachedFiles: string[]
  lineComments: FileLineComment[]
  attachedImages: AttachedImage[]
  onRemoveAgent: (name: string) => void
  onRemoveSkill: (name: string) => void
  onRemoveFile: (relPath: string) => void
  onRemoveLineComment: (id: string) => void
  onRemoveImage: (id: string) => void
}

export const ComposerChipsRow: Component<ComposerChipsRowProps> = (props) => (
  <Show
    when={
      props.attachedFiles.length > 0 ||
      props.lineComments.length > 0 ||
      terminalSelections().length > 0 ||
      props.attachedImages.length > 0 ||
      props.loadedSkills.length > 0 ||
      props.agentMentions.length > 0
    }
  >
    <div class="ctx-chips-row">
      <For each={props.agentMentions}>
        {(agent) => (
          <AgentChip
            name={agent.name}
            description={agent.description}
            source={agent.source}
            readonly={agent.readonly}
            onRemove={() => props.onRemoveAgent(agent.name)}
          />
        )}
      </For>
      <For each={props.loadedSkills}>
        {(s) => <SkillChip skill={s} onRemove={() => props.onRemoveSkill(s.name)} />}
      </For>
      <For each={props.attachedFiles}>
        {(p) => <FileChip relPath={p} onRemove={() => props.onRemoveFile(p)} />}
      </For>
      <For each={props.lineComments}>
        {(comment) => (
          <LineCommentChip
            comment={comment}
            onRemove={() => props.onRemoveLineComment(comment.id)}
          />
        )}
      </For>
      <For each={terminalSelections()}>
        {(selection) => (
          <TerminalSelectionChip
            selection={selection}
            onRemove={() => removeTerminalSelection(selection.id)}
          />
        )}
      </For>
      <For each={props.attachedImages}>
        {(image) => <ImageChip image={image} onRemove={() => props.onRemoveImage(image.id)} />}
      </For>
    </div>
  </Show>
)
