import { AlertTriangle, Check, Copy } from '@/lib/icons'
import { type Component, createSignal, createTrackedEffect, onCleanup, Show } from 'solid-js'

export interface ToolCopyButtonProps {
  text: string
  label?: string
  copiedLabel?: string
  class?: string
}

export const ToolCopyButton: Component<ToolCopyButtonProps> = (props) => {
  const [state, setState] = createSignal<'idle' | 'copied' | 'error'>('idle')
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  let copyGen = 0

  onCleanup(() => {
    disposed = true
    copyGen += 1
    if (timer) clearTimeout(timer)
  })

  createTrackedEffect(() => {
    void props.text
    copyGen += 1
    if (timer) clearTimeout(timer)
    timer = undefined
    setState('idle')
  })

  const scheduleReset = (gen: number) => {
    if (disposed || gen !== copyGen) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      if (!disposed && gen === copyGen) setState('idle')
    }, 1400)
  }

  const handleCopy = () => {
    const payload = props.text
    if (!payload) return
    const gen = ++copyGen
    const write = navigator.clipboard?.writeText
    if (!write) {
      setState('error')
      scheduleReset(gen)
      return
    }
    void write
      .call(navigator.clipboard, payload)
      .then(() => {
        if (disposed || gen !== copyGen) return
        setState('copied')
        scheduleReset(gen)
      })
      .catch(() => {
        if (disposed || gen !== copyGen) return
        setState('error')
        scheduleReset(gen)
      })
  }

  const idleLabel = () => props.label ?? 'Copy'
  const ariaLabel = () => {
    if (state() === 'copied') return props.copiedLabel ?? 'Copied'
    if (state() === 'error') return 'Copy failed'
    return idleLabel()
  }

  return (
    <button
      type="button"
      class={
        props.class
          ? `${props.class}${state() === 'error' ? ' is-error' : ''}`
          : `tool-detail-copy-btn${state() === 'error' ? ' is-error' : ''}`
      }
      aria-label={ariaLabel()}
      title={ariaLabel()}
      onClick={handleCopy}
    >
      <Show
        when={state() === 'copied'}
        fallback={
          <Show when={state() === 'error'} fallback={<Copy size={12} aria-hidden="true" />}>
            <AlertTriangle size={12} aria-hidden="true" />
          </Show>
        }
      >
        <Check size={12} aria-hidden="true" />
      </Show>
      <Show when={props.label}>
        <span>{ariaLabel()}</span>
      </Show>
    </button>
  )
}
