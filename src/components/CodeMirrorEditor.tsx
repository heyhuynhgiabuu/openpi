/**
 * CodeMirrorEditor — thin CM6 wrapper for FilePreviewPane.
 *
 * Replaces the custom LineNumberedEditor (textarea + Shiki).
 * Keeps the same props surface so FilePreviewPane needs minimal changes.
 */

import { Compartment, EditorState, Prec } from '@codemirror/state'
import { EditorView, highlightTrailingWhitespace, keymap } from '@codemirror/view'
import { vim } from '@replit/codemirror-vim'
import { basicSetup } from 'codemirror'
import { createTrackedEffect, createSignal, onSettled } from 'solid-js'
import { useColorScheme } from '../lib/colorScheme'
import { diagnosticsFor } from './editor/diagnostics'
import { languageFor } from './editor/language'
import { getActiveSearchMatch, searchHighlightExtension } from './editor/search'
import {
  codeMirrorThemeForCurrentAppTheme,
  EDITOR_THEMES,
  type EditorThemeId,
  editorChromeTheme,
  isEditorThemeId,
} from './editor/theme'

export type { EditorThemeId }
export { EDITOR_THEMES, isEditorThemeId }

// ── Props ────────────────────────────────────────────────────────────────────

export interface CodeMirrorEditorProps {
  value: string
  onChange: (v: string) => void
  filename: string
  /** Callback to expose the EditorView instance for external DOM access (scroll sync, focus) */
  onViewInit?: (view: EditorView) => void
  onExtraScroll?: () => void
  onFindRequest?: () => void
  onReplaceRequest?: () => void
  wordWrap?: boolean
  readOnly?: boolean
  vimMode?: boolean
  editorTheme?: EditorThemeId
  searchQuery?: string
  searchCaseSensitive?: boolean
  searchWholeWord?: boolean
  searchRegex?: boolean
  searchCurrentIndex?: number
}

// ── Component ────────────────────────────────────────────────────────────────

export function CodeMirrorEditor(props: CodeMirrorEditorProps) {
  let editorRef!: HTMLDivElement
  let view: EditorView | undefined
  const [ready, setReady] = createSignal(false)
  const colorScheme = useColorScheme()
  const languageCompartment = new Compartment()
  const diagnosticsCompartment = new Compartment()
  const themeCompartment = new Compartment()
  const searchHighlightCompartment = new Compartment()
  const wordWrapCompartment = new Compartment()
  const vimCompartment = new Compartment()
  const qualityCompartment = new Compartment()
  const readOnlyCompartment = new Compartment()
  const readOnlyExtensions = (ro: boolean) =>
    ro ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []

  onSettled(() => {
    view = new EditorView({
      state: EditorState.create({
        doc: props.value,
        extensions: [
          Prec.highest(
            keymap.of([
              {
                key: 'Mod-f',
                run: () => {
                  props.onFindRequest?.()
                  return true
                },
              },
              {
                key: 'Mod-Alt-f',
                run: () => {
                  props.onReplaceRequest?.()
                  return true
                },
              },
              {
                key: 'Mod-Shift-f',
                run: () => {
                  props.onReplaceRequest?.()
                  return true
                },
              },
            ])
          ),
          vimCompartment.of(props.vimMode ? vim() : []),
          basicSetup,
          EditorState.allowMultipleSelections.of(true),
          themeCompartment.of(codeMirrorThemeForCurrentAppTheme(props.editorTheme)),
          editorChromeTheme,
          wordWrapCompartment.of(props.wordWrap ? EditorView.lineWrapping : []),
          searchHighlightCompartment.of(
            searchHighlightExtension({
              text: props.value,
              query: props.searchQuery,
              caseSensitive: props.searchCaseSensitive,
              wholeWord: props.searchWholeWord,
              regex: props.searchRegex,
              currentIndex: props.searchCurrentIndex,
            })
          ),
          languageCompartment.of(languageFor(props.filename)),
          diagnosticsCompartment.of(diagnosticsFor(props.filename)),
          qualityCompartment.of(highlightTrailingWhitespace()),
          readOnlyCompartment.of(readOnlyExtensions(Boolean(props.readOnly))),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              props.onChange(update.state.doc.toString())
            }
          }),
        ],
      }),
      parent: editorRef,
    })

    props.onViewInit?.(view)
    setReady(true)

    return () => {
      view?.destroy()
      view = undefined
    }
  })

  // Sync external value changes into editor (avoid loops — only when different)
  createTrackedEffect(() => {
    if (!ready() || !view) return
    const current = view.state.doc.toString()
    if (current !== props.value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: props.value },
      })
    }
  })

  createTrackedEffect(() => {
    if (!ready() || !view) return
    view.dispatch({
      effects: [
        languageCompartment.reconfigure(languageFor(props.filename)),
        diagnosticsCompartment.reconfigure(diagnosticsFor(props.filename)),
      ],
    })
  })

  createTrackedEffect(() => {
    colorScheme()
    if (!ready() || !view) return
    view.dispatch({
      effects: themeCompartment.reconfigure(codeMirrorThemeForCurrentAppTheme(props.editorTheme)),
    })
  })

  createTrackedEffect(() => {
    if (!ready() || !view) return
    view.dispatch({
      effects: wordWrapCompartment.reconfigure(props.wordWrap ? EditorView.lineWrapping : []),
    })
  })

  createTrackedEffect(() => {
    if (!ready() || !view) return
    view.dispatch({
      effects: vimCompartment.reconfigure(props.vimMode ? vim() : []),
    })
  })

  createTrackedEffect(() => {
    if (!ready() || !view) return
    view.dispatch({
      effects: qualityCompartment.reconfigure(highlightTrailingWhitespace()),
    })
  })

  createTrackedEffect(() => {
    if (!ready() || !view) return
    view.dispatch({
      effects: readOnlyCompartment.reconfigure(readOnlyExtensions(Boolean(props.readOnly))),
    })
  })

  createTrackedEffect(() => {
    if (!ready() || !view) return
    view.dispatch({
      effects: searchHighlightCompartment.reconfigure(
        searchHighlightExtension({
          text: props.value,
          query: props.searchQuery,
          caseSensitive: props.searchCaseSensitive,
          wholeWord: props.searchWholeWord,
          regex: props.searchRegex,
          currentIndex: props.searchCurrentIndex,
        })
      ),
    })
  })

  createTrackedEffect(() => {
    if (!ready() || !view) return
    const match = getActiveSearchMatch({
      text: props.value,
      query: props.searchQuery,
      caseSensitive: props.searchCaseSensitive,
      wholeWord: props.searchWholeWord,
      regex: props.searchRegex,
      currentIndex: props.searchCurrentIndex,
    })
    if (!match) return

    view.dispatch({
      effects: EditorView.scrollIntoView(match.from, { y: 'center' }),
    })
  })

  return (
    <div
      ref={editorRef!}
      class="cm-editor-wrapper"
      style={{ height: '100%', overflow: 'hidden' }}
    />
  )
}
