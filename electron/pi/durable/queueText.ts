import { formatImageQueueLabel } from './inputImages'

/**
 * Pure helpers for stripping OpenPi's auto-injected context prefixes from queued
 * messages so QueueList labels and withdrawn composer drafts stay clean.
 */

const LEADING_INJECTED_BLOCK_RE =
  /^(?:(?:Use these file-specific line comments as context for the next response:\s*\n+)?<(?:workbench_context|file|skill|file_comment)\b[^>]*>[\s\S]*?<\/(?:workbench_context|file|skill|file_comment)>|(?:(?:Elements picked in the in-app browser|Text selected in the in-app browser|Console errors and warnings from the in-app browser)[^\n]*\n+)?<(?:browser_element|browser_selection|browser_console)\b[^>]*>[\s\S]*?<\/(?:browser_element|browser_selection|browser_console)>)\s*/i

export function stripInjectedContextPrefix(raw: string): string {
  let text = raw.trim()
  while (LEADING_INJECTED_BLOCK_RE.test(text)) {
    text = text.replace(LEADING_INJECTED_BLOCK_RE, '').trim()
  }
  return text
}

export interface QueuedTextPair {
  displayText: string
  draftText: string
}

export function formatQueuedTexts(rawUserText: string, imageCount: number): QueuedTextPair {
  const trimmed = rawUserText.trim()
  // `buildSessionPromptPayload('', contextPrefix)` folds context-only attachments into `cmd.text`.
  // Preserve literal user text verbatim whenever non-context text is present.
  const isContextOnly = trimmed.length > 0 && stripInjectedContextPrefix(trimmed).length === 0
  const draftText = isContextOnly ? '' : trimmed
  const displayText =
    imageCount > 0
      ? formatImageQueueLabel(draftText, imageCount)
      : draftText || '(attached context)'
  return { displayText, draftText }
}
