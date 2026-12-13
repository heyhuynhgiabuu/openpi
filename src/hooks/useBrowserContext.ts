/**
 * useBrowserContext.ts — composer state for in-app browser context: picked
 * elements, context-menu text selections, and the console-error snapshot. All
 * arrive as untrusted page data (BROWSER_PICK_RESULT push or explicit invoke)
 * and are consumed into a fenced prompt prefix on send.
 */
import { createSignal, onCleanup } from 'solid-js'
import type { BrowserConsoleEntry } from '../lib/ipc'
import {
  BROWSER_ELEMENTS_MAX,
  formatBrowserElementsPrompt,
  type BrowserElementItem,
} from '../lib/browserElements'
import {
  BROWSER_SELECTIONS_MAX,
  formatBrowserSelectionsPrompt,
  formatConsoleErrorsPrompt,
  type BrowserConsoleItem,
  type BrowserSelectionItem,
} from '../lib/browserContext'

const nextId = (prefix: string) => globalThis.crypto?.randomUUID?.() ?? `${prefix}-${Date.now()}`

export function useBrowserContext() {
  const [browserElements, setBrowserElements] = createSignal<BrowserElementItem[]>([])
  const [browserSelections, setBrowserSelections] = createSignal<BrowserSelectionItem[]>([])
  const [browserConsole, setBrowserConsole] = createSignal<BrowserConsoleItem | null>(null)

  const offPickResult = window.openpi?.browser?.onBrowserPickResult((result) => {
    if (result.type === 'selection') {
      const sel: BrowserSelectionItem = {
        text: result.text,
        url: result.url,
        title: result.title,
        id: nextId('sel'),
      }
      setBrowserSelections((prev) =>
        prev.some((s) => s.url === sel.url && s.text === sel.text)
          ? prev
          : [...prev, sel].slice(-BROWSER_SELECTIONS_MAX)
      )
      return
    }
    if (result.type !== 'picked') return
    const el: BrowserElementItem = { ...result.element, id: nextId('pick') }
    setBrowserElements((prev) =>
      prev.some((e) => e.url === el.url && e.selector === el.selector && e.html === el.html)
        ? prev
        : [...prev, el].slice(-BROWSER_ELEMENTS_MAX)
    )
  })
  onCleanup(() => offPickResult?.())

  /** Attach the newest guest console errors/warnings as a single chip. */
  const addBrowserConsole = (entries: BrowserConsoleEntry[]) => {
    if (entries.length === 0) return
    setBrowserConsole({ id: nextId('console'), entries })
  }

  const hasContext = () =>
    browserElements().length > 0 || browserSelections().length > 0 || browserConsole() !== null

  /** Consume all pending browser context into a prompt prefix. */
  const collectPrefix = () => {
    let prefix = ''
    const elements = browserElements()
    if (elements.length > 0) {
      prefix = formatBrowserElementsPrompt(elements)
      setBrowserElements([])
    }
    const selections = browserSelections()
    if (selections.length > 0) {
      const selectionsPrefix = formatBrowserSelectionsPrompt(selections)
      prefix = prefix ? `${prefix}\n\n${selectionsPrefix}` : selectionsPrefix
      setBrowserSelections([])
    }
    const consoleSnapshot = browserConsole()
    if (consoleSnapshot) {
      const consolePrefix = formatConsoleErrorsPrompt(consoleSnapshot.entries)
      prefix = prefix ? `${prefix}\n\n${consolePrefix}` : consolePrefix
      setBrowserConsole(null)
    }
    return prefix
  }

  return {
    browserElements,
    browserSelections,
    browserConsole,
    removeBrowserElement: (id: string) =>
      setBrowserElements((prev) => prev.filter((el) => el.id !== id)),
    removeBrowserSelection: (id: string) =>
      setBrowserSelections((prev) => prev.filter((s) => s.id !== id)),
    removeBrowserConsole: (id: string) =>
      setBrowserConsole((prev) => (prev?.id === id ? null : prev)),
    addBrowserConsole,
    hasContext,
    collectPrefix,
  }
}
