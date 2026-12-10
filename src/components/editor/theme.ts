import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { tags } from '@lezer/highlight'

const openPiHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword], color: 'var(--shiki-token-keyword)' },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp],
    color: 'var(--shiki-token-string)',
  },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    color: 'var(--shiki-token-comment)',
    fontStyle: 'italic',
  },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.typeName,
      tags.className,
    ],
    color: 'var(--shiki-token-function)',
  },
  {
    tag: [tags.number, tags.bool, tags.null, tags.atom, tags.constant(tags.variableName)],
    color: 'var(--shiki-token-constant)',
  },
  {
    tag: [tags.propertyName, tags.attributeName, tags.variableName],
    color: 'var(--shiki-token-parameter)',
  },
  { tag: [tags.link, tags.url], color: 'var(--shiki-token-link)', textDecoration: 'underline' },
  {
    tag: [tags.punctuation, tags.separator, tags.bracket, tags.operator],
    color: 'var(--shiki-token-punctuation)',
  },
  { tag: tags.heading, color: 'var(--ink)', fontWeight: '600' },
  { tag: tags.inserted, color: 'var(--status-added)' },
  { tag: tags.deleted, color: 'var(--status-deleted)' },
  { tag: tags.invalid, color: 'var(--danger)' },
])

export const editorChromeTheme = EditorView.theme({
  '&': {
    fontSize: '12.5px',
    fontFamily: "'Berkeley Mono', 'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
    backgroundColor: 'transparent',
    color: 'var(--ink)',
    height: '100%',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: "'Berkeley Mono', 'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
    lineHeight: '1.6',
    backgroundColor: 'transparent',
  },
  '.cm-content': {
    backgroundColor: 'transparent',
    caretColor: 'var(--ink)',
  },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    borderRight: '1px solid var(--hairline)',
    color: 'var(--graphite)',
    fontSize: '11px',
    minWidth: '36px',
  },
  '.cm-gutter': { backgroundColor: 'transparent' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--surface-soft)' },
  '.cm-activeLine': { backgroundColor: 'var(--surface-soft)' },
  '.cm-cursor': { borderLeftColor: 'var(--ink)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 28%, transparent)',
  },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--surface-soft)',
    color: 'var(--graphite)',
    border: '1px solid var(--hairline)',
    borderRadius: '2px',
    padding: '0 4px',
    fontSize: '11px',
  },
  '.cm-matchingBracket': {
    backgroundColor: 'rgba(55, 148, 255, 0.1)',
    outline: '1px solid var(--accent)',
  },
  '.cm-openpi-searchMatch': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 30%, transparent)',
    borderRadius: '2px',
  },
  '.cm-openpi-searchMatch-current': {
    backgroundColor: 'color-mix(in srgb, var(--warning) 45%, var(--accent) 20%)',
    outline: '1px solid color-mix(in srgb, var(--warning) 70%, transparent)',
  },
  '.cm-diagnostic-error': {
    borderBottom: '1px dotted var(--danger)',
  },
  '.cm-trailingSpace': {
    backgroundColor: 'rgba(255, 85, 85, 0.15)',
  },
})

export const openPiSyntaxTheme: Extension = [
  editorChromeTheme,
  syntaxHighlighting(openPiHighlightStyle),
]
