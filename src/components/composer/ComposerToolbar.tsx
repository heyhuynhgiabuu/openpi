import { Paperclip } from '@/lib/icons'
import { type Component, Show } from 'solid-js'
import type {
  ConversationPermissionState,
  ModelInfo,
  PermissionMode,
  SessionStats,
} from '../../lib/ipc'
import type { RunUsage } from '../../lib/runUsage'
import { isMacPlatform } from '../../lib/shortcutFormat'
import { ContextUsageButton, RunUsageBadge, TpsBadge } from './Badges'
import { ContextPicker } from './ContextPicker'
import { DeliveryMode } from './DeliveryMode'
import { ModelPicker } from './ModelPicker'
import { PermissionPicker } from './PermissionPicker'
import { SendButton } from './SendButton'
import { ThinkingPicker } from './ThinkingPicker'
import type { QueueMode } from './types'

export interface ComposerToolbarProps {
  cwd: string | null
  attachedPaths: Set<string>
  attachedFilesCount: number
  lineCommentsCount: number
  browserElementsCount: number
  browserContextCount: number
  attachedImagesCount: number
  loadedSkillsCount: number
  input: string
  shellMode: boolean
  isStreaming: boolean
  isShellRunning: boolean
  queueMode: QueueMode
  pickerOpen: boolean
  modelOpen: boolean
  modelSearch: string
  thinkingOpen: boolean
  thinkingLevel: string
  currentModel: ModelInfo | null
  filteredModels: () => ModelInfo[]
  contextPercent?: number | null
  sessionStats?: SessionStats | null
  agentTps?: number | null
  runUsage?: RunUsage
  onTogglePicker: () => void
  onClosePicker: () => void
  onAddFile: (relPath: string) => void
  onToggleModel: () => void
  onModelSearchChange: (v: string) => void
  onSelectModel: (model: ModelInfo) => void
  onConnectProvider: () => void
  onManageModels: () => void
  onCloseModel: () => void
  onToggleThinking: () => void
  onThinkingLevel: (level: string) => void
  onCloseThinking: () => void
  onQueueMode: (mode: QueueMode | ((mode: QueueMode) => QueueMode)) => void
  onSend: () => void
  onShellSend: () => void
  onAbort: () => void
  pickerRef: (el: HTMLDivElement) => void
  modelRef: (el: HTMLDivElement) => void
  thinkingRef: (el: HTMLDivElement) => void
  permissionOpen?: boolean
  permissionState?: ConversationPermissionState
  onTogglePermission?: () => void
  onSelectPermissionMode?: (mode: PermissionMode) => void
  onClosePermission?: () => void
  permissionRef?: (el: HTMLDivElement) => void
}

export const ComposerToolbar: Component<ComposerToolbarProps> = (props) => (
  <div class="composer-toolbar">
    <div class="composer-toolbar-left">
      <div ref={props.pickerRef} class="composer-picker">
        <button
          type="button"
          class={`composer-tool-btn composer-add-ctx-btn${props.pickerOpen ? ' is-open' : ''}`}
          onClick={props.onTogglePicker}
          title={`Add context file (${isMacPlatform() ? '⌘/' : 'Ctrl+/'})`}
          aria-label="Add context file"
        >
          <Paperclip size={13} strokeWidth={2} />
        </button>

        <Show when={props.pickerOpen}>
          <ContextPicker
            cwd={props.cwd}
            attachedPaths={props.attachedPaths}
            onSelect={(f) => props.onAddFile(f.relativePath)}
            onClose={props.onClosePicker}
          />
        </Show>
      </div>

      <span class="composer-toolbar-divider" aria-hidden="true" />

      <ModelPicker
        modelOpen={props.modelOpen}
        modelSearch={props.modelSearch}
        currentModel={props.currentModel}
        filteredModels={props.filteredModels}
        onToggle={props.onToggleModel}
        onSearchChange={props.onModelSearchChange}
        onSelectModel={props.onSelectModel}
        onConnectProvider={props.onConnectProvider}
        onManageModels={props.onManageModels}
        onClose={props.onCloseModel}
        wrapperRef={props.modelRef}
      />

      <ThinkingPicker
        thinkingOpen={props.thinkingOpen}
        thinkingLevel={props.thinkingLevel}
        thinkingLevels={props.currentModel?.thinkingLevels}
        onToggle={props.onToggleThinking}
        onSelect={props.onThinkingLevel}
        onClose={props.onCloseThinking}
        wrapperRef={props.thinkingRef}
      />

      <Show when={props.contextPercent !== null && props.contextPercent !== undefined}>
        <span class="composer-toolbar-divider" aria-hidden="true" />
        <ContextUsageButton percent={props.contextPercent as number} stats={props.sessionStats} />
      </Show>

      <Show when={props.agentTps !== null && props.agentTps !== undefined && props.agentTps > 0}>
        <TpsBadge tps={props.agentTps as number} />
      </Show>

      <Show when={props.runUsage}>
        {(usage) => (
          <Show when={usage().turns > 0}>
            <span class="composer-toolbar-divider" aria-hidden="true" />
            <RunUsageBadge usage={usage()} streaming={props.isStreaming} />
          </Show>
        )}
      </Show>

      <Show when={props.permissionState}>
        {(state) => (
          <Show when={props.onSelectPermissionMode}>
            {(onSelect) => (
              <>
                <span class="composer-toolbar-divider" aria-hidden="true" />
                <PermissionPicker
                  open={props.permissionOpen ?? false}
                  state={state()}
                  onToggle={() => props.onTogglePermission?.()}
                  onSelect={(mode) => onSelect()(mode)}
                  onClose={() => props.onClosePermission?.()}
                  wrapperRef={(el) => props.permissionRef?.(el)}
                />
              </>
            )}
          </Show>
        )}
      </Show>
    </div>

    <div class="composer-toolbar-right">
      <Show when={props.isStreaming}>
        <DeliveryMode queueMode={props.queueMode} onQueueMode={props.onQueueMode} />
        <span class="composer-toolbar-divider" aria-hidden="true" />
      </Show>

      <SendButton
        isStreaming={props.isStreaming}
        isShellRunning={props.isShellRunning}
        shellMode={props.shellMode}
        input={props.input}
        attachedFilesCount={props.attachedFilesCount}
        lineCommentsCount={props.lineCommentsCount}
        browserElementsCount={props.browserElementsCount}
        browserContextCount={props.browserContextCount}
        attachedImagesCount={props.attachedImagesCount}
        loadedSkillsCount={props.loadedSkillsCount}
        onSend={props.onSend}
        onShellSend={props.onShellSend}
        onAbort={props.onAbort}
      />
    </div>
  </div>
)
