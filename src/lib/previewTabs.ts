import type { OpenPiSubagentNode } from './ipc'
import { subagentDisplayName } from './subagentDisplay'

const DIFF_PREVIEW_TAB = 'openpi-diff://review'
const FILES_PREVIEW_TAB = 'openpi-tab://files'
const HISTORY_PREVIEW_TAB = 'openpi-tab://history'
const NEW_PREVIEW_TAB = 'openpi-tab://new'
const SIDE_QUESTION_TAB = 'openpi-tab://btw'
const BROWSER_TAB = 'openpi-tab://browser'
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

export function makeBrowserTab(): string {
  return BROWSER_TAB
}

export function isBrowserTab(tab: string | undefined): boolean {
  return tab === BROWSER_TAB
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
    isBrowserTab(tab) ||
    isSubagentPreviewTab(tab)
  )
}

export function previewTabLabel(tab: string, subagents?: readonly OpenPiSubagentNode[]): string {
  if (isDiffPreviewTab(tab)) return 'Review'
  if (isFilesPreviewTab(tab)) return 'Files'
  if (isHistoryPreviewTab(tab)) return 'History'
  if (isNewPreviewTab(tab)) return 'New Tab'
  if (isSideQuestionTab(tab)) return 'Side Question'
  if (isBrowserTab(tab)) return 'Browser'
  const subagentId = parseSubagentPreviewTab(tab)
  if (subagentId !== null) {
    const match = subagents?.find((node) => node.childConversationIds.includes(subagentId))
    return match ? subagentDisplayName(match) : `Subagent #${subagentId}`
  }
  const normalized = tab.replace(/\\/g, '/')
  return normalized.split('/').pop() ?? normalized
}

/**
 * Active index after some tabs close. A surviving active tab stays active even when tabs
 * before it close; if it closed, the first surviving tab after it (else the last) takes over.
 */
export function activeIndexAfterClose(
  before: readonly string[],
  activeIdx: number,
  after: readonly string[]
): number {
  if (after.length === 0) return 0
  const active = before[activeIdx]
  const kept = active === undefined ? -1 : after.indexOf(active)
  if (kept >= 0) return kept
  const survivorsBefore = before.slice(0, activeIdx).filter((tab) => after.includes(tab)).length
  return Math.min(survivorsBefore, after.length - 1)
}
