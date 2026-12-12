import { createMemo, createSignal, createTrackedEffect, type Setter } from 'solid-js'
import {
  collectCodeSearchMatches,
  collectMatchLineNumbers,
  isValidCodeSearchQuery,
  lineNumberAtOffset,
} from '../lib/codeSearch'

export interface FindEditorHandle {
  focus: () => void
  /** The element that scrolls (CM6 `scrollDOM`), used to sync split-view scrolling. */
  getScrollDom: () => HTMLElement | undefined
  selectRange: (from: number, to: number) => void
  selectRanges: (ranges: ReadonlyArray<{ from: number; to: number }>) => void
  replaceRange: (from: number, to: number, text: string) => void
  replaceAll: (ranges: ReadonlyArray<{ from: number; to: number }>, text: string) => void
  scrollToOffset: (offset: number) => void
}

export interface UseFilePreviewFindOptions {
  getEditBuffer: () => string
  setEditBuffer?: (v: string) => void
  editorHandle: () => FindEditorHandle | undefined
  getMode: () => string
  findOpen?: () => boolean
  onFindOpened?: () => void
  onOpenFindInPreview?: () => void
}

export interface UseFilePreviewFindReturn {
  findOpen: () => boolean
  setFindOpen: Setter<boolean>
  findQuery: () => string
  setFindQuery: Setter<string>
  findMatchIndex: () => number
  setFindMatchIndex: Setter<number>
  findCaseSensitive: () => boolean
  setFindCaseSensitive: Setter<boolean>
  findWholeWord: () => boolean
  setFindWholeWord: Setter<boolean>
  findRegex: () => boolean
  setFindRegex: Setter<boolean>
  findReplaceOpen: () => boolean
  setFindReplaceOpen: Setter<boolean>
  replaceQuery: () => string
  setReplaceQuery: Setter<string>
  findInSelection: () => boolean
  setFindInSelection: Setter<boolean>
  findMatches: () => Array<{ index: number; length: number }>
  findTotal: () => number
  safeMatchIndex: () => number
  findQueryIsInvalid: () => boolean
  searchHitLines: () => Set<number>
  activeMatchLine: () => number | null
  setFindInputRef: (el: HTMLInputElement) => void
  setReplaceInputRef: (el: HTMLInputElement) => void
  openFindBar: (withReplace?: boolean) => void
  closeFindBar: () => void
  findNext: () => void
  findPrev: () => void
  replaceNext: () => void
  replaceAll: () => void
  selectAllMatches: () => void
  toggleInSelection: () => void
}

export function useFilePreviewFind(options: UseFilePreviewFindOptions): UseFilePreviewFindReturn {
  const { getEditBuffer, setEditBuffer, editorHandle } = options

  const [findOpen, setFindOpen] = createSignal(false)
  const [findQuery, setFindQuery] = createSignal('')
  const [findMatchIndex, setFindMatchIndex] = createSignal(0)
  const [findCaseSensitive, setFindCaseSensitive] = createSignal(false)
  const [findWholeWord, setFindWholeWord] = createSignal(false)
  const [findRegex, setFindRegex] = createSignal(false)
  const [findReplaceOpen, setFindReplaceOpen] = createSignal(false)
  const [replaceQuery, setReplaceQuery] = createSignal('')
  const [findInSelection, setFindInSelection] = createSignal(false)

  let _findInputRef: HTMLInputElement | undefined
  let _replaceInputRef: HTMLInputElement | undefined
  const setFindInputRef = (el: HTMLInputElement) => {
    _findInputRef = el
  }
  const setReplaceInputRef = (el: HTMLInputElement) => {
    _replaceInputRef = el
  }

  const findMatches = createMemo(() =>
    collectCodeSearchMatches({
      text: getEditBuffer(),
      query: findQuery(),
      caseSensitive: findCaseSensitive(),
      wholeWord: findWholeWord(),
      regex: findRegex(),
    })
  )

  const findTotal = createMemo(() => findMatches().length)

  const safeMatchIndex = createMemo(() =>
    findTotal() === 0 ? 0 : ((findMatchIndex() % findTotal()) + findTotal()) % findTotal()
  )

  const findQueryIsInvalid = createMemo(() => {
    if (findQuery() === '') return false
    return !isValidCodeSearchQuery({
      text: getEditBuffer(),
      query: findQuery(),
      regex: findRegex(),
    })
  })

  const searchHitLines = createMemo(() => {
    if (!findOpen() || !findQuery()) return new Set<number>()
    return collectMatchLineNumbers(getEditBuffer(), findMatches())
  })

  const activeMatchLine = createMemo(() => {
    if (!findOpen() || !findQuery()) return null
    const match = findMatches()[safeMatchIndex()]
    return match ? lineNumberAtOffset(getEditBuffer(), match.index) : null
  })

  const openFindBar = (withReplace = false) => {
    if (options.getMode() === 'preview') options.onOpenFindInPreview?.()
    setFindOpen(true)
    if (withReplace) {
      setFindReplaceOpen(true)
      setTimeout(() => _replaceInputRef?.focus(), 30)
    } else {
      setTimeout(() => _findInputRef?.focus(), 30)
    }
  }

  const closeFindBar = () => {
    setFindOpen(false)
    setFindQuery('')
    setFindMatchIndex(0)
    setFindReplaceOpen(false)
    setReplaceQuery('')
    setFindInSelection(false)
  }

  const selectMatchAt = (index: number) => {
    const matches = findMatches()
    if (!matches.length) return
    const handle = editorHandle()
    if (!handle) return
    const safeIndex = ((index % matches.length) + matches.length) % matches.length
    const match = matches[safeIndex]
    if (!match) return
    handle.selectRange(match.index, match.index + match.length)
    handle.focus()
  }

  const findNext = () => {
    const next = safeMatchIndex() + 1
    setFindMatchIndex(next)
    selectMatchAt(next)
  }

  const findPrev = () => {
    const next = safeMatchIndex() - 1
    setFindMatchIndex(next)
    selectMatchAt(next)
  }

  const replaceNext = () => {
    const matches = findMatches()
    const match = matches[safeMatchIndex()]
    if (!match) return
    const replacement = replaceQuery()
    const handle = editorHandle()
    if (handle) {
      handle.replaceRange(match.index, match.index + match.length, replacement)
    } else if (setEditBuffer) {
      const text = getEditBuffer()
      setEditBuffer(
        text.slice(0, match.index) + replacement + text.slice(match.index + match.length)
      )
    }
  }

  const replaceAll = () => {
    const matches = findMatches()
    if (!matches.length) return
    const replacement = replaceQuery()
    const handle = editorHandle()
    if (handle) {
      handle.replaceAll(
        matches.map((match) => ({ from: match.index, to: match.index + match.length })),
        replacement
      )
    } else if (setEditBuffer) {
      let result = getEditBuffer()
      for (let i = matches.length - 1; i >= 0; i--) {
        const m = matches[i]
        if (m) result = result.slice(0, m.index) + replacement + result.slice(m.index + m.length)
      }
      setEditBuffer(result)
    }
    setFindMatchIndex(0)
  }

  const selectAllMatches = () => {
    const matches = findMatches()
    if (!matches.length) return
    const handle = editorHandle()
    if (!handle) return
    handle.selectRanges(
      matches.map((match) => ({ from: match.index, to: match.index + match.length }))
    )
    handle.focus()
  }

  const toggleInSelection = () => {
    setFindInSelection(false)
    setFindMatchIndex(0)
  }

  createTrackedEffect(() => {
    const matches = findMatches()
    const idx = safeMatchIndex()
    if (matches.length === 0 || !findOpen()) return
    const match = matches[idx]
    const handle = editorHandle()
    if (!match || !handle) return
    handle.scrollToOffset(match.index)
  })

  createTrackedEffect(() => {
    if (!options.findOpen?.()) return
    openFindBar()
    options.onFindOpened?.()
  })

  return {
    findOpen,
    setFindOpen,
    findQuery,
    setFindQuery,
    findMatchIndex,
    setFindMatchIndex,
    findCaseSensitive,
    setFindCaseSensitive,
    findWholeWord,
    setFindWholeWord,
    findRegex,
    setFindRegex,
    findReplaceOpen,
    setFindReplaceOpen,
    replaceQuery,
    setReplaceQuery,
    findInSelection,
    setFindInSelection,
    findMatches,
    findTotal,
    safeMatchIndex,
    findQueryIsInvalid,
    searchHitLines,
    activeMatchLine,
    setFindInputRef,
    setReplaceInputRef,
    openFindBar,
    closeFindBar,
    findNext,
    findPrev,
    replaceNext,
    replaceAll,
    selectAllMatches,
    toggleInSelection,
  }
}
