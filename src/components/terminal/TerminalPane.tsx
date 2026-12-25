import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal } from '@xterm/xterm'
import { createTrackedEffect, createSignal, onSettled, untrack } from 'solid-js'
import { type AppearancePreferences, buildTerminalFontStack } from '../../lib/appearancePreferences'
import { useAppearanceState } from '../../lib/useAppearanceState'
import { parseTerminalIntegrationData } from './shellIntegration'
import { formatTerminalExitBanner, formatTerminalOpenError } from './terminalTabs'
import { terminalThemeFor } from './terminalTheme'
import { getActiveColorScheme, useColorScheme } from '../../lib/colorScheme'
import { isPtyNotFoundError } from '../../lib/daemon/webOpenPiPtyHelpers'
import { clearActiveTerminalSelection } from '../../lib/terminalSelection'
import { publishTerminalSnippet, snippetFromLines } from '../../lib/terminalSnippet'
import {
  attachTerminalSelectionBridge,
  type TerminalSelectionBridge,
} from './terminalSelectionBridge'
import 'nerdfonts-web/nf.css'

interface Props {
  id: string
  ptyId?: string
  exited?: boolean
  cwd: string
  label?: string
  isVisible: boolean
  onExit?: (id: string) => void
  onPtyIdChange?: (id: string, ptyId: string) => void
  onCwdChange?: (id: string, cwd: string) => void
  onTitleChange?: (id: string, title: string) => void
  onSendSelectionToChat?: (id: string, text: string) => void
}

const NERD_SYMBOL_FONT = 'NerdFontsSymbols Nerd Font'
const TERMINAL_FONT_SIZE = 15

async function loadTerminalFonts(fontSize: number, preferredFont = ''): Promise<void> {
  if (!document.fonts?.load) return

  const fontNames = [preferredFont, NERD_SYMBOL_FONT]
    .flatMap((font) => font.split(','))
    .map((font) => font.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean)

  await Promise.allSettled(fontNames.map((font) => document.fonts.load(`${fontSize}px "${font}"`)))
}

export function TerminalPane(props: Props) {
  let containerRef!: HTMLDivElement
  let term: Terminal | null = null
  let fitAddon: FitAddon | null = null
  let selectionBridge: TerminalSelectionBridge | null = null
  let ptyId: string | null = null
  const [terminalReady, setTerminalReady] = createSignal(false)
  const colorScheme = useColorScheme()
  const appearance = useAppearanceState()

  createTrackedEffect(() => {
    const scheme = colorScheme()
    if (terminalReady() && term) {
      term.options.theme = terminalThemeFor(scheme)
    }
  })

  // Publish visible terminal's last lines periodically when content changes.
  let lastPublished: string | null = null
  const publishSnapshot = (): void => {
    if (!term) return
    const buffer = term.buffer.active
    const lines: string[] = []
    for (let row = 0; row < buffer.length; row++) {
      lines.push(buffer.getLine(row)?.translateToString(true) ?? '')
    }
    const snippet = snippetFromLines(lines)
    if (snippet !== lastPublished) {
      lastPublished = snippet
      publishTerminalSnippet(props.id, snippet)
    }
  }
  createTrackedEffect(() => {
    if (!props.isVisible || !terminalReady()) return
    publishSnapshot()
    untrack(() => selectionBridge?.sync())
    const sampler = setInterval(publishSnapshot, 2_000)
    return () => {
      clearInterval(sampler)
      // Hand the snippet over: a hidden tab must not speak for the workbench.
      if (lastPublished !== null) {
        lastPublished = null
        publishTerminalSnippet(props.id, null)
      }
      clearActiveTerminalSelection(props.id)
    }
  })

  onSettled(() => {
    let disposed = false
    let attachingPtyId: string | null = null
    let detachedPtyId: string | null = null
    let onDataDisposable: { dispose: () => void } | null = null
    let onTitleDisposable: { dispose: () => void } | null = null
    let unsubData: (() => void) | null = null
    let unsubExit: (() => void) | null = null
    const nextTerm = new Terminal({
      theme: terminalThemeFor(getActiveColorScheme()),
      fontFamily: buildTerminalFontStack(''),
      fontSize: TERMINAL_FONT_SIZE,
      lineHeight: 1.12,
      letterSpacing: 0,
      fontWeight: 400,
      fontWeightBold: 600,
      cursorStyle: 'block',
      cursorBlink: true,
      scrollback: 5000,
      customGlyphs: true,
      allowProposedApi: true,
    })

    const nextFitAddon = new FitAddon()
    const webLinksAddon = new WebLinksAddon()
    let webglAddon: WebglAddon | null = null
    nextTerm.loadAddon(nextFitAddon)
    nextTerm.loadAddon(webLinksAddon)

    try {
      webglAddon = new WebglAddon()
      webglAddon.onContextLoss(() => {
        webglAddon?.dispose()
        webglAddon = null
      })
      nextTerm.loadAddon(webglAddon)
    } catch {
      // Fall back to the default canvas renderer when WebGL is unavailable.
    }

    const applyTerminalAppearance = (prefs: AppearancePreferences) => {
      nextTerm.options.fontFamily = buildTerminalFontStack(prefs.terminalFont)
      nextTerm.options.fontSize = prefs.fontSize
      nextTerm.options.screenReaderMode = prefs.screenReaderMode
      if (fitAddon && term && containerRef.offsetWidth > 0 && containerRef.offsetHeight > 0) {
        try {
          fitAddon.fit()
          if (ptyId) window.openpi.pty.resize(ptyId, term.cols, term.rows)
        } catch {
          // ignore transient resize failures while the terminal is hidden.
        }
      }
    }

    const startTerminal = async () => {
      const initialAppearance = untrack(appearance)
      lastAppliedTerminalKey = `${initialAppearance.terminalFont}\0${initialAppearance.fontSize}\0${initialAppearance.screenReaderMode}`
      applyTerminalAppearance(initialAppearance)
      await loadTerminalFonts(initialAppearance.fontSize, initialAppearance.terminalFont)
      if (disposed) return
      nextTerm.open(containerRef)
      nextFitAddon.fit()
      onTitleDisposable = nextTerm.onTitleChange((title) => {
        if (!disposed) props.onTitleChange?.(props.id, title)
      })
      selectionBridge = attachTerminalSelectionBridge({
        term: nextTerm,
        tabId: props.id,
        getCwd: () => props.cwd,
        getLabel: () => props.label,
        isVisible: () => props.isVisible,
        isDisposed: () => disposed,
        onSendSelectionToChat: props.onSendSelectionToChat,
      })

      term = nextTerm
      fitAddon = nextFitAddon
      setTerminalReady(true)
      if (untrack(() => props.exited)) {
        nextTerm.write(formatTerminalExitBanner(false))
        return
      }
      const { cols, rows } = nextTerm
      const ptyApi = window.openpi.pty
      const initialPtyId = props.ptyId
      attachingPtyId = initialPtyId && ptyApi.attach ? initialPtyId : null
      let createdNew = !attachingPtyId
      const connectPty =
        initialPtyId && ptyApi.attach
          ? ptyApi.attach(initialPtyId).catch((e: unknown) => {
              if (!disposed && isPtyNotFoundError(e)) {
                attachingPtyId = null
                createdNew = true
                return ptyApi.create(props.cwd, cols, rows)
              }
              throw e
            })
          : ptyApi.create(props.cwd, cols, rows)
      connectPty
        .then((id) => {
          attachingPtyId = null
          if (disposed) {
            if (!createdNew && ptyApi.detach) {
              if (detachedPtyId !== id) ptyApi.detach(id)
            } else void ptyApi.close(id)
            return
          }
          ptyId = id
          ptyApi.resize(id, nextTerm.cols, nextTerm.rows)
          onDataDisposable = nextTerm.onData((data) => ptyId && ptyApi.write(ptyId, data))
          unsubData = ptyApi.onData(({ id: msgId, data }) => {
            if (msgId !== ptyId) return
            const parsed = parseTerminalIntegrationData(data)
            if (parsed.cwd) props.onCwdChange?.(props.id, parsed.cwd)
            if (parsed.data) nextTerm.write(parsed.data)
          })
          unsubExit = ptyApi.onExit(({ id: msgId, disconnected }) => {
            if (msgId !== ptyId) return
            nextTerm.write(formatTerminalExitBanner(disconnected))
            ptyId = null
            if (!disconnected) props.onExit?.(props.id)
          })
          if (ptyApi.detach) props.onPtyIdChange?.(props.id, id)
        })
        .catch((err: unknown) => {
          attachingPtyId = null
          if (!disposed) nextTerm.write(`\r\n[${formatTerminalOpenError(err, props.cwd)}]\r\n`)
        })
    }
    void startTerminal()
    return () => {
      disposed = true
      onDataDisposable?.dispose()
      onTitleDisposable?.dispose()
      selectionBridge?.dispose()
      selectionBridge = null
      clearActiveTerminalSelection(props.id)
      unsubData?.()
      unsubExit?.()
      const detachTarget = ptyId ?? attachingPtyId
      if (window.openpi.pty.detach && detachTarget) {
        detachedPtyId = detachTarget
        window.openpi.pty.detach(detachTarget)
      } else if (ptyId) void window.openpi.pty.close(ptyId)
      ptyId = null
      webglAddon?.dispose()
      nextTerm.dispose()
      term = null
      fitAddon = null
      setTerminalReady(false)
    }
  })

  let lastAppliedTerminalKey = ''
  createTrackedEffect(() => {
    const prefs = appearance()
    if (!terminalReady() || !term) return
    const nextKey = `${prefs.terminalFont}\0${prefs.fontSize}\0${prefs.screenReaderMode}`
    if (nextKey === lastAppliedTerminalKey) return
    lastAppliedTerminalKey = nextKey
    term.options.fontFamily = buildTerminalFontStack(prefs.terminalFont)
    term.options.fontSize = prefs.fontSize
    term.options.screenReaderMode = prefs.screenReaderMode
    if (fitAddon && containerRef.offsetWidth > 0 && containerRef.offsetHeight > 0) {
      try {
        fitAddon.fit()
        if (ptyId) window.openpi.pty.resize(ptyId, term.cols, term.rows)
      } catch {}
    }
  })

  createTrackedEffect(() => {
    if (!props.isVisible || !terminalReady() || !fitAddon || !term) return

    const fit = () => {
      if (!fitAddon || !term || !containerRef.offsetWidth || !containerRef.offsetHeight) return
      try {
        fitAddon.fit()
        if (ptyId) window.openpi.pty.resize(ptyId, term.cols, term.rows)
      } catch {}
    }
    const animationFrame = requestAnimationFrame(fit)
    const timer = setTimeout(fit, 80)
    const observer = new ResizeObserver(fit)
    observer.observe(containerRef)
    if (containerRef.parentElement) observer.observe(containerRef.parentElement)
    return () => {
      cancelAnimationFrame(animationFrame)
      clearTimeout(timer)
      observer.disconnect()
    }
  })

  return (
    <div
      ref={(el) => {
        containerRef = el
      }}
      class="terminal-pane-inner"
      style={{ width: '100%', height: '100%', overflow: 'hidden' }}
    />
  )
}
