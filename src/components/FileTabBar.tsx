/**
 * FileTabBar — horizontal scrollable tab strip for open files and special tabs
 * (Review, New Tab launcher, Subagent Inspector) in the preview pane.
 *
 * Authority: purely presentational; parent owns the open-file and tab state.
 */

import { Bot, Clock3, FilePen, FolderOpen, Globe, MessageCircle, Plus, X } from '@/lib/icons'
import { For } from 'solid-js'
import { FileIcon } from '../lib/fileIcons'
import type { OpenPiSubagentNode } from '../lib/ipc'
import {
  diffPreviewPath,
  isBrowserTab,
  isDiffPreviewTab,
  isFilesPreviewTab,
  isHistoryPreviewTab,
  isNewPreviewTab,
  isSideQuestionTab,
  isSubagentPreviewTab,
  previewTabLabel,
} from '../lib/previewTabs'

interface FileTabBarProps {
  files: string[]
  activeIndex: number
  subagents?: readonly OpenPiSubagentNode[]
  onSelect: (idx: number) => void
  onClose: (idx: number) => void
  onNewTab: () => void
}

function renderTabIcon(file: string) {
  if (isDiffPreviewTab(file)) return <FilePen size={13} />
  if (isFilesPreviewTab(file)) return <FolderOpen size={13} />
  if (isHistoryPreviewTab(file)) return <Clock3 size={13} />
  if (isSubagentPreviewTab(file)) return <Bot size={13} />
  if (isSideQuestionTab(file)) return <MessageCircle size={13} />
  if (isNewPreviewTab(file)) return <Plus size={13} />
  if (isBrowserTab(file)) return <Globe size={13} class="ftb-icon-browser" />
  const normalized = file.replace(/\\/g, '/')
  return <FileIcon name={normalized.split('/').pop() ?? file} size={13} />
}

export function FileTabBar(props: FileTabBarProps) {
  return (
    <section class="ftb-bar" aria-label="Open tabs">
      <div class="ftb-tabs" role="tablist">
        <For each={props.files}>
          {(file, i) => {
            const label = () => previewTabLabel(file, props.subagents)
            return (
              <div
                role="tab"
                tabindex={0}
                aria-selected={i() === props.activeIndex ? 'true' : 'false'}
                class={`ftb-tab${i() === props.activeIndex ? ' is-active' : ''}`}
                onClick={() => props.onSelect(i())}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    props.onSelect(i())
                  }
                }}
                title={isDiffPreviewTab(file) ? diffPreviewPath(file) : label()}
              >
                {renderTabIcon(file)}
                <span class="ftb-tab-name">{label()}</span>
                <button
                  type="button"
                  class="ftb-tab-close"
                  onClick={(e) => {
                    e.stopPropagation()
                    props.onClose(i())
                  }}
                  title={`Close ${label()}`}
                  aria-label={`Close ${label()}`}
                >
                  <X size={11} strokeWidth={2.2} />
                </button>
              </div>
            )
          }}
        </For>
      </div>
      <button
        type="button"
        class="ftb-search"
        onClick={props.onNewTab}
        title="New tab"
        aria-label="New tab"
      >
        <Plus size={14} strokeWidth={2} />
      </button>
    </section>
  )
}
