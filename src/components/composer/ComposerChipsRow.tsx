import { type Component, For, Show } from 'solid-js'
import type { BrowserConsoleItem, BrowserSelectionItem } from '../../lib/browserContext'
import type { BrowserElementItem } from '../../lib/browserElements'
import type { AttachedImage } from '../../lib/attachedImages'
import type { FileLineComment } from '../../lib/fileLineComments'
import type { SkillItem } from '../../lib/ipc'
import { removeTerminalSelection, terminalSelections } from '../../lib/terminalSelection'
import {
  AgentChip,
  BrowserConsoleChip,
  BrowserElementChip,
  BrowserSelectionChip,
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
  browserElements: BrowserElementItem[]
  browserSelections: BrowserSelectionItem[]
  browserConsole: BrowserConsoleItem | null
  attachedImages: AttachedImage[]
  onRemoveAgent: (name: string) => void
  onRemoveSkill: (name: string) => void
  onRemoveFile: (relPath: string) => void
  onRemoveLineComment: (id: string) => void
  onRemoveBrowserElement: (id: string) => void
  onRemoveBrowserSelection: (id: string) => void
  onRemoveBrowserConsole: (id: string) => void
  onRemoveImage: (id: string) => void
}

export const ComposerChipsRow: Component<ComposerChipsRowProps> = (props) => (
  <Show
    when={
      props.attachedFiles.length > 0 ||
      props.lineComments.length > 0 ||
      props.browserElements.length > 0 ||
      props.browserSelections.length > 0 ||
      terminalSelections().length > 0 ||
      props.browserConsole !== null ||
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
      <For each={props.browserElements}>
        {(element) => (
          <BrowserElementChip
            element={element}
            onRemove={() => props.onRemoveBrowserElement(element.id)}
          />
        )}
      </For>
      <For each={props.browserSelections}>
        {(selection) => (
          <BrowserSelectionChip
            selection={selection}
            onRemove={() => props.onRemoveBrowserSelection(selection.id)}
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
      <Show when={props.browserConsole}>
        {(item) => (
          <BrowserConsoleChip
            item={item()}
            onRemove={() => props.onRemoveBrowserConsole(item().id)}
          />
        )}
      </Show>
      <For each={props.attachedImages}>
        {(image) => <ImageChip image={image} onRemove={() => props.onRemoveImage(image.id)} />}
      </For>
    </div>
  </Show>
)
