import { createSignal, onCleanup } from 'solid-js'
import { type DiagnosticsBundle, diagnosticsBundleSchema } from '../lib/ipc'

export type DiagnosticsCopyState =
  | { type: 'idle' }
  | { type: 'copying' }
  | { type: 'copied'; announcement: string }
  | { type: 'failed'; announcement: string; reason: string }

export interface UseDiagnosticsReportCopyOptions {
  getBundle?: () => (() => Promise<DiagnosticsBundle>) | undefined
  writeClipboard?: () => ((text: string) => Promise<void>) | undefined
  successResetMs?: number
  errorResetMs?: number
}

// VoiceOver skips identical consecutive announcements from the same live region.
let lastAnnouncement = ''

function uniqueAnnouncement(base: string): string {
  const message = base === lastAnnouncement ? `${base}\u00A0` : base
  lastAnnouncement = message
  return message
}

export function resetDiagnosticsAnnouncementForTests(): void {
  lastAnnouncement = ''
}

export function useDiagnosticsReportCopy(options: UseDiagnosticsReportCopyOptions = {}) {
  const [state, setState] = createSignal<DiagnosticsCopyState>({ type: 'idle' })
  let resetTimer: ReturnType<typeof setTimeout> | undefined
  let requestId = 0
  let disposed = false

  const clearTimer = () => {
    if (resetTimer !== undefined) {
      clearTimeout(resetTimer)
      resetTimer = undefined
    }
  }

  onCleanup(() => {
    disposed = true
    clearTimer()
  })

  const scheduleReset = (ms: number, id: number) => {
    clearTimer()
    resetTimer = setTimeout(() => {
      resetTimer = undefined
      if (!disposed && id === requestId) setState({ type: 'idle' })
    }, ms)
  }

  const copyReport = async (): Promise<void> => {
    if (state().type === 'copying') return
    clearTimer()
    requestId += 1
    const id = requestId
    setState({ type: 'copying' })

    try {
      const fetchBundle = options.getBundle?.() ?? (() => window.openpi.getDiagnosticsBundle())
      const rawBundle = await fetchBundle()
      const bundle = diagnosticsBundleSchema.parse(rawBundle)
      const json = JSON.stringify(bundle, null, 2)
      const writeText =
        options.writeClipboard?.() ??
        (async (text: string) => {
          if (!navigator.clipboard?.writeText) {
            throw new Error('Clipboard API unavailable')
          }
          await navigator.clipboard.writeText(text)
        })
      await writeText(json)
      if (disposed || id !== requestId) return
      setState({ type: 'copied', announcement: uniqueAnnouncement('Copied') })
      scheduleReset(options.successResetMs ?? 2500, id)
    } catch (err) {
      if (disposed || id !== requestId) return
      const reason = err instanceof Error ? err.message : String(err)
      setState({ type: 'failed', announcement: uniqueAnnouncement('Copy failed'), reason })
      scheduleReset(options.errorResetMs ?? 3500, id)
    }
  }

  return {
    state,
    copyReport,
  }
}
