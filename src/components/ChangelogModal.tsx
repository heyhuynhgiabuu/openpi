import { Dialog } from '@kobalte/core/dialog'
import { X } from '@/lib/icons'
import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { createSignal, createTrackedEffect, Show } from 'solid-js'
import { useOverlayRegistration } from '../lib/overlayState'

type ChangelogModalProps = {
  open: boolean
  onClose: () => void
}

export function ChangelogModal(props: ChangelogModalProps) {
  useOverlayRegistration(() => props.open)
  const [html, setHtml] = createSignal<string | null>(null)
  const [loading, setLoading] = createSignal(false)

  createTrackedEffect(() => {
    if (!props.open) {
      setHtml(null)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    void (async () => {
      try {
        const raw = await window.openpi.getChangelog()
        const next = raw
          ? DOMPurify.sanitize(await marked.parse(raw))
          : '<p>Changelog not available.</p>'
        if (!cancelled) setHtml(next)
      } catch {
        if (!cancelled) setHtml('<p>Could not load changelog.</p>')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  })

  return (
    <Dialog open={props.open} onOpenChange={(v) => !v && props.onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay class="changelog-modal-overlay" />
        <Dialog.Content class="changelog-modal">
          <div class="changelog-modal-header">
            <Dialog.Title class="changelog-modal-title">What's New</Dialog.Title>
            <Dialog.CloseButton class="changelog-modal-close" aria-label="Close">
              <X size={16} />
            </Dialog.CloseButton>
          </div>

          <div class="changelog-modal-body">
            <Show when={!loading()} fallback={<div class="changelog-loading">Loading…</div>}>
              <Show when={html()} keyed>
                {(content) => (
                  // eslint-disable-next-line solid/no-innerhtml
                  <div class="changelog-content markdown-body" innerHTML={content} />
                )}
              </Show>
            </Show>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog>
  )
}
