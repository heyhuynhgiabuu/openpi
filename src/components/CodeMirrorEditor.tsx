/**
 * CodeMirrorEditor — lazy-loaded CM6 wrapper for FilePreviewPane Raw/Edit mode.
 */

import { Compartment, EditorSelection, EditorState, Prec } from '@codemirror/state'
import { EditorView, highlightTrailingWhitespace, keymap } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import { createSignal, createTrackedEffect, onSettled } from 'solid-js'
import type { FindEditorHandle } from '../hooks/useFilePreviewFind'
import { diagnosticsFor } from './editor/diagnostics'
import { languageFor } from './editor/language'
import { getActiveSearchMatch, searchHighlightExtension } from './editor/search'
import { openPiSyntaxTheme } from './editor/theme'

export interface CodeMirrorEditorProps {
  value: string
  onChange: (v: string) => void
  filename: string
  onHandleInit?: (handle: FindEditorHandle | undefined) => void
  onExtraScroll?: () => void
  onFindRequest?: () => void
  onReplaceRequest?: () => void
  wordWrap?: boolean
  readOnly?: boolean
  searchQuery?: string
  searchCaseSensitive?: boolean
  searchWholeWord?: boolean
  searchRegex?: boolean
  searchCurrentIndex?: number
}

function createHandle(view: EditorView): FindEditorHandle {
  return {
    focus: () => view.focus(),
    // CM6 scrolls `.cm-scroller`, not the outer `.cm-editor`.
    getScrollDom: () => view.scrollDOM,
    selectRange: (from, to) => {
      view.dispatch({
        selection: EditorSelection.range(from, to),
        effects: EditorView.scrollIntoView(from, { y: 'center' }),
      })
    },
    selectRanges: (ranges) => {
      view.dispatch({
        selection: EditorSelection.create(ranges.map((r) => EditorSelection.range(r.from, r.to))),
        scrollIntoView: true,
      })
    },
    replaceRange: (from, to, text) => {
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
        scrollIntoView: true,
      })
    },
    replaceAll: (ranges, text) => {
      view.dispatch({
        changes: ranges.map((r) => ({ from: r.from, to: r.to, insert: text })),
        selection: { anchor: ranges[0]?.from ?? 0 },
        scrollIntoView: true,
      })
    },
    scrollToOffset: (offset) => {
      view.dispatch({ effects: EditorView.scrollIntoView(offset, { y: 'center' }) })
    },
  }
}

export function CodeMirrorEditor(props: CodeMirrorEditorProps) {
  let editorRef: HTMLDivElement | undefined
  let view: EditorView | undefined
  const [ready, setReady] = createSignal(false)
  const languageCompartment = new Compartment()
  const diagnosticsCompartment = new Compartment()
  const searchHighlightCompartment = new Compartment()
  const wordWrapCompartment = new Compartment()
  const readOnlyCompartment = new Compartment()
  const readOnlyExtensions = (ro: boolean) =>
    ro ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []

  onSettled(() => {
    if (!editorRef) return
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
          basicSetup,
          EditorState.allowMultipleSelections.of(true),
          openPiSyntaxTheme,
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
          highlightTrailingWhitespace(),
          readOnlyCompartment.of(readOnlyExtensions(Boolean(props.readOnly))),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) props.onChange(update.state.doc.toString())
          }),
        ],
      }),
      parent: editorRef,
    })

    props.onHandleInit?.(createHandle(view))
    setReady(true)
    const scroller = view.scrollDOM
    const onScroll = () => props.onExtraScroll?.()
    scroller.addEventListener('scroll', onScroll, { passive: true })

    return () => {
      scroller.removeEventListener('scroll', onScroll)
      props.onHandleInit?.(undefined)
      view?.destroy()
      view = undefined
    }
  })

  createTrackedEffect(() => {
    if (!ready() || !view) return
    const current = view.state.doc.toString()
    if (current !== props.value) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: props.value } })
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
    if (!ready() || !view) return
    view.dispatch({
      effects: wordWrapCompartment.reconfigure(props.wordWrap ? EditorView.lineWrapping : []),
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
    view.dispatch({ effects: EditorView.scrollIntoView(match.from, { y: 'center' }) })
  })

  return (
    <div
      ref={(el) => {
        editorRef = el
      }}
      class="cm-editor-wrapper"
      style={{ height: '100%', overflow: 'hidden' }}
    />
  )
}
