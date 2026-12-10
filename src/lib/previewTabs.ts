import type { OpenPiSubagentNode } from './ipc'

const DIFF_PREVIEW_TAB = 'openpi-diff://review'
const FILES_PREVIEW_TAB = 'openpi-tab://files'
const HISTORY_PREVIEW_TAB = 'openpi-tab://history'
const NEW_PREVIEW_TAB = 'openpi-tab://new'
const SIDE_QUESTION_TAB = 'openpi-tab://btw'
const SUBAGENT_TAB_PREFIX = 'openpi-subagent://'

export function makeDiffPreviewTab(): string {
  return DIFF_PREVIEW_TAB
}

export function isDiffPreviewTab(tab: string | undefined): boolean {
  return tab === DIFF_PREVIEW_TAB
}

export function diffPreviewPath(tab: string): string {
  return isDiffPreviewTab(tab) ? 'Review' : tab
}

export function makeFilesPreviewTab(): string {
  return FILES_PREVIEW_TAB
}

export function isFilesPreviewTab(tab: string | undefined): boolean {
  return tab === FILES_PREVIEW_TAB
}

export function makeHistoryPreviewTab(): string {
  return HISTORY_PREVIEW_TAB
}

export function isHistoryPreviewTab(tab: string | undefined): boolean {
  return tab === HISTORY_PREVIEW_TAB
}

export function makeNewPreviewTab(): string {
  return NEW_PREVIEW_TAB
}

export function isNewPreviewTab(tab: string | undefined): boolean {
  return tab === NEW_PREVIEW_TAB
}

export function makeSideQuestionTab(): string {
  return SIDE_QUESTION_TAB
}

export function isSideQuestionTab(tab: string | undefined): boolean {
  return tab === SIDE_QUESTION_TAB
}

export function makeSubagentPreviewTab(childConversationId: number): string {
  return `${SUBAGENT_TAB_PREFIX}${childConversationId}`
}

export function isSubagentPreviewTab(tab: string | undefined): boolean {
  return parseSubagentPreviewTab(tab) !== null
}

export function parseSubagentPreviewTab(tab: string | undefined): number | null {
  if (!tab || !tab.startsWith(SUBAGENT_TAB_PREFIX)) return null
  const raw = tab.slice(SUBAGENT_TAB_PREFIX.length)
  if (!/^[1-9]\d*$/.test(raw)) return null
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

export function isSpecialPreviewTab(tab: string | undefined): boolean {
  return (
    isDiffPreviewTab(tab) ||
    isFilesPreviewTab(tab) ||
    isHistoryPreviewTab(tab) ||
    isNewPreviewTab(tab) ||
    isSideQuestionTab(tab) ||
    isSubagentPreviewTab(tab)
  )
}

export function previewTabLabel(tab: string, subagents?: readonly OpenPiSubagentNode[]): string {
  if (isDiffPreviewTab(tab)) return 'Review'
  if (isFilesPreviewTab(tab)) return 'Files'
  if (isHistoryPreviewTab(tab)) return 'History'
  if (isNewPreviewTab(tab)) return 'New Tab'
  if (isSideQuestionTab(tab)) return 'Side Question'
  const subagentId = parseSubagentPreviewTab(tab)
  if (subagentId !== null) {
    const match = subagents?.find((node) => node.childConversationIds.includes(subagentId))
    return match?.name ?? match?.preset ?? `Subagent #${subagentId}`
  }
  const normalized = tab.replace(/\\/g, '/')
  return normalized.split('/').pop() ?? normalized
}
