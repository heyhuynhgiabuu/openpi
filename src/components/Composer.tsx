import { type Component, createMemo, createSignal, Show } from 'solid-js'
import { getPendingOrUploadingCount } from '../lib/pendingAttachments'
import { terminalSelections } from '../lib/terminalSelection'
import { isRemoteWorkspaceKey } from '../lib/workspaceLocation'
import { SkillPicker, SlashCommandPicker } from './composer/CommandPicker'
import { ComposerAttachmentsRow } from './composer/ComposerAttachmentsRow'
import { ComposerChipsRow } from './composer/ComposerChipsRow'
import { ComposerHint } from './composer/ComposerHint'
import { ComposerToolbar } from './composer/ComposerToolbar'
import { MentionPicker } from './composer/MentionPicker'
import { QueueList } from './composer/QueueList'
import { ShellBanner } from './composer/ShellBanner'
import type { ComposerProps } from './composer/types'
import { useComposerDropdowns } from './composer/useComposerDropdowns'
import { useComposerInput } from './composer/useComposerInput'
import { useComposerKeybindings } from './composer/useComposerKeybindings'
import { useComposerPickers } from './composer/useComposerPickers'
import { useComposerImages } from './composer/useComposerImages'
import { useComposerTextareaKeyboard } from './composer/useComposerTextareaKeyboard'
import { usePromptHistory } from './composer/usePromptHistory'

export { formatSlashCommandInput } from './composer/helpers'

// ─── Main Composer ───────────────────────────────────────────────────────────

export const Composer: Component<ComposerProps> = (props) => {
  const [shellMode, setShellMode] = createSignal(false)

  let textareaEl: HTMLTextAreaElement | undefined

  const pickers = useComposerPickers({
    cwd: () => props.cwd,
    input: () => props.input,
    shellMode,
    onInput: props.onInput,
    attachedPaths: () => attachedSet(),
    onAddFile: props.onAddFile,
    onAddSkill: props.onAddSkill,
    availableAgentTypes: () => props.availableAgentTypes,
    textareaEl: () => textareaEl,
    coreCommands: props.coreCommands,
  })

  const history = usePromptHistory({
    input: () => props.input,
    onInput: props.onInput,
    promptHistory: () => props.promptHistory,
  })

  const attachedSet = createMemo(() => new Set(props.attachedFiles))
  const terminalSelectionsCount = () => terminalSelections().length

  // Wrap onSend to prepend agent mention tokens, then clear chips
  const handleSend = () => {
    const mentions = pickers.agentMentions()
    if (mentions.length > 0) {
      const prefix = mentions.map((a) => `@${a.name}`).join(' ')
      props.onInput(`${prefix} ${props.input}`)
    }
    pickers.clearAgentMentions()
    props.onSend()
  }

  const textareaOnKeyDown = useComposerTextareaKeyboard({
    shellMode,
    setShellMode,
    onShellSend: props.onShellSend,
    isStreaming: () => props.isStreaming,
    input: () => props.input,
    promptHistoryLength: () => props.promptHistory.length,
    ...pickers,
    ...history,
    handleSend,
    onQueueMode: props.onQueueMode as (mode: string | ((prev: string) => string)) => void,
  })

  const textareaOnInput = useComposerInput({
    shellMode,
    historyIndex: history.historyIndex,
    setHistoryIndex: history.setHistoryIndex,
    slashOpen: pickers.slashOpen,
    setSlashOpen: pickers.setSlashOpen,
    setSlashQuery: pickers.setSlashQuery,
    skillOpen: pickers.skillOpen,
    setSkillOpen: pickers.setSkillOpen,
    setSkillQuery: pickers.setSkillQuery,
    textareaEl: () => textareaEl,
    onInput: props.onInput,
    updateFileMentionPicker: pickers.updateFileMentionPicker,
    closeFileMentionPicker: pickers.closeFileMentionPicker,
  })

  const images = useComposerImages({ onAddImageFiles: props.onAddImageFiles })

  const dropdowns = useComposerDropdowns({
    models: () => props.models,
    setSlashOpen: pickers.setSlashOpen,
    setSkillOpen: pickers.setSkillOpen,
  })

  useComposerKeybindings({
    input: () => props.input,
    isStreaming: () => props.isStreaming,
    shellMode,
    setShellMode,
    setPickerOpen: dropdowns.setPickerOpen,
    modelOpen: dropdowns.modelOpen,
    setModelOpen: dropdowns.setModelOpen,
    modelSearchRef: dropdowns.getModelSearchRef,
    textareaEl: () => textareaEl,
    closeFileMentionPicker: pickers.closeFileMentionPicker,
    setSlashOpen: pickers.setSlashOpen,
    setSkillOpen: pickers.setSkillOpen,
    thinkingLevel: () => props.thinkingLevel,
    thinkingLevels: () => props.currentModel?.thinkingLevels,
    onThinkingLevel: props.onThinkingLevel,
    onInput: props.onInput,
    onQueueMode: props.onQueueMode as (fn: (m: string) => string) => void,
  })

  return (
    <div class="composer-wrap">
      <div class="composer-inner">
        {/* ── Inline @ file mention picker — floats above composer box ───── */}
        <Show when={pickers.fileMentionOpen()}>
          <MentionPicker
            query={pickers.fileMentionTrigger()?.query ?? ''}
            fileResults={pickers.fileMentionResults()}
            agentResults={pickers.filteredAgents()}
            activeIdx={pickers.fileMentionActiveIdx()}
            attachedPaths={attachedSet()}
            onSelectFile={pickers.applyFileMention}
            onSelectAgent={pickers.applyAgentMention}
            onSetActiveIdx={(idx) => pickers.setFileMentionActiveIdx(idx)}
          />
        </Show>

        {/* ── Slash command picker — floats above composer box ───────────── */}
        <Show when={pickers.slashOpen() && pickers.filteredCmds().length > 0}>
          <SlashCommandPicker
            commands={pickers.filteredCmds()}
            activeIdx={pickers.slashActiveIdx()}
            onSelect={pickers.applySlashCommand}
            onSetActiveIdx={(idx) => pickers.setSlashActiveIdx(idx)}
          />
        </Show>

        {/* ── Skill picker — triggered by /skill: ───────────────── */}
        <Show when={pickers.skillOpen() && pickers.filteredSkills().length > 0}>
          <SkillPicker
            skills={pickers.filteredSkills()}
            activeIdx={pickers.skillActiveIdx()}
            onSelect={pickers.applySkill}
            onSetActiveIdx={(idx) => pickers.setSkillActiveIdx(idx)}
          />
        </Show>

        {/* ── Pending queue list ────────────────────────────────────── */}
        <QueueList
          steeringQueue={props.steeringQueue}
          followUpQueue={props.followUpQueue}
          queuedItems={props.queuedItems}
          onWithdrawQueued={props.onWithdrawQueued}
          onDeleteQueued={props.onDeleteQueued}
        />

        {/* ── Composer box ─────────────────────────────────────────────── */}
        <div
          class={`composer-box${shellMode() ? ' is-shell-mode' : ''}${images.dragOver() ? ' is-drag-over' : ''}${
            props.isStreaming
              ? props.queueMode === 'steer'
                ? ' is-steer-mode'
                : props.queueMode === 'followup'
                  ? ' is-followup-mode'
                  : ''
              : ''
          }`}
          onDragOver={images.onDragOver}
          onDragLeave={images.onDragLeave}
          onDrop={images.onDrop}
        >
          <Show when={props.imageError}>
            {(error) => (
              <div class="composer-image-error" role="alert">
                <span>{error()}</span>
                <button type="button" onClick={props.onClearImageError} aria-label="Dismiss">
                  ×
                </button>
              </div>
            )}
          </Show>
          <ComposerChipsRow
            agentMentions={pickers.agentMentions()}
            loadedSkills={props.loadedSkills}
            attachedFiles={props.attachedFiles}
            lineComments={props.lineComments}
            onRemoveAgent={pickers.removeAgentMention}
            onRemoveSkill={props.onRemoveSkill}
            onRemoveFile={props.onRemoveFile}
            onRemoveLineComment={props.onRemoveLineComment}
            attachedImages={props.attachedImages}
            onRemoveImage={props.onRemoveImage}
          />
          <ComposerAttachmentsRow conversationId={props.conversationId ?? null} cwd={props.cwd} />

          <ShellBanner shellMode={shellMode()} onCancel={() => setShellMode(false)} />

          <textarea
            ref={(el) => {
              textareaEl = el
              props.setTextareaRef(el)
            }}
            rows={3}
            placeholder={
              shellMode()
                ? 'Enter shell command…'
                : props.isStreaming
                  ? props.queueMode === 'steer'
                    ? 'Interrupt Pi after current tool calls…'
                    : props.queueMode === 'followup'
                      ? 'Queue message for when Pi finishes…'
                      : 'Message Pi…'
                  : `Ask Pi about ${props.workspaceName}…`
            }
            value={props.input}
            onInput={textareaOnInput}
            onKeyDown={textareaOnKeyDown}
            onPaste={images.onPaste}
          />

          <ComposerToolbar
            cwd={props.cwd}
            attachedPaths={attachedSet()}
            attachedFilesCount={
              props.attachedFiles.length +
              (isRemoteWorkspaceKey(props.cwd)
                ? 0
                : getPendingOrUploadingCount(props.conversationId ?? null))
            }
            lineCommentsCount={props.lineComments.length}
            terminalSelectionsCount={terminalSelectionsCount()}
            attachedImagesCount={props.attachedImages.length}
            loadedSkillsCount={props.loadedSkills.length}
            input={props.input}
            shellMode={shellMode()}
            isStreaming={props.isStreaming}
            isShellRunning={props.isShellRunning}
            queueMode={props.queueMode}
            pickerOpen={dropdowns.pickerOpen()}
            modelOpen={dropdowns.modelOpen()}
            modelSearch={dropdowns.modelSearch()}
            thinkingLevel={props.thinkingLevel}
            currentModel={props.currentModel}
            filteredModels={dropdowns.filteredModels}
            allModels={props.models}
            orchestrator={props.orchestrator}
            onSetOrchestrator={props.onSetOrchestrator}
            contextPercent={props.contextPercent}
            sessionStats={props.sessionStats}
            agentTps={props.agentTps}
            runUsage={props.runUsage}
            onTogglePicker={dropdowns.togglePicker}
            onClosePicker={() => dropdowns.setPickerOpen(false)}
            onAddFile={props.onAddFile}
            onToggleModel={dropdowns.toggleModel}
            onModelSearchChange={(v) => dropdowns.setModelSearch(v)}
            onSelectModel={(m, level) => {
              props.onSelectModel(m, level)
              dropdowns.setModelSearch('')
            }}
            onConnectProvider={props.onConnectProvider}
            onManageModels={props.onManageModels}
            onCloseModel={dropdowns.closeModel}
            onThinkingLevel={(level) => props.onThinkingLevel(level)}
            onQueueMode={props.onQueueMode}
            onSend={handleSend}
            onShellSend={props.onShellSend}
            onAbort={props.onAbort}
            pickerRef={dropdowns.setPickerRef}
            modelRef={dropdowns.setModelRef}
            permissionOpen={dropdowns.permissionOpen()}
            permissionState={props.permissionState}
            onTogglePermission={dropdowns.togglePermission}
            onSelectPermissionMode={props.onSelectPermissionMode}
            onClosePermission={() => dropdowns.setPermissionOpen(false)}
            permissionRef={dropdowns.setPermissionRef}
          />
        </div>

        <ComposerHint
          shellMode={shellMode()}
          isStreaming={props.isStreaming}
          awaitingPrompt={props.awaitingPrompt}
          queueMode={props.queueMode}
        />
      </div>
    </div>
  )
}
