import { createSignal, createTrackedEffect, Show } from 'solid-js'

export interface ConfirmGateMessageProps {
  message: string
  containerClass: string
}

/**
 * Renders a confirm gate command/path preview with an explicit scroll indicator whenever
 * content overflows below the fold so long commands cannot silently hide their tail.
 */
export function ConfirmGateMessage(props: ConfirmGateMessageProps) {
  const [preEl, setPreEl] = createSignal<HTMLPreElement | undefined>(undefined)
  const [moreBelow, setMoreBelow] = createSignal(false)

  createTrackedEffect(() => {
    const el = preEl()
    void props.message
    if (!el) return
    const sync = () => {
      setMoreBelow(
        el.scrollHeight > el.clientHeight + 2 &&
          el.scrollTop + el.clientHeight < el.scrollHeight - 4
      )
    }
    sync()
    el.addEventListener('scroll', sync, { passive: true })
    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(sync)
      observer.observe(el)
    }
    return () => {
      el.removeEventListener('scroll', sync)
      observer?.disconnect()
    }
  })

  const scrollToBottom = () => {
    const el = preEl()
    if (!el) return
    el.scrollTop = el.scrollHeight
    el.focus({ preventScroll: true })
  }

  return (
    <div class={props.containerClass}>
      <pre ref={setPreEl} class="ask-modal-code" tabindex={-1}>
        {props.message}
      </pre>
      <Show when={moreBelow()}>
        <button type="button" class="ask-modal-code-more" onClick={scrollToBottom}>
          More content below — jump to bottom
        </button>
      </Show>
    </div>
  )
}
