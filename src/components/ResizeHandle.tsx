/**
 * ResizeHandle — drag to resize adjacent panels.
 *
 * Usage:
 *   <ResizeHandle
 *     direction="horizontal"        // left/right drag changes width
 *     onResize={(delta) => setWidth(w => clamp(w + delta, min, max))}
 *   />
 *
 * Renders a thin invisible hit-target that becomes visible on hover.
 * Authority: pure renderer — no IPC, no side effects beyond calling onResize.
 */

import type { Component } from 'solid-js'

interface ResizeHandleProps {
  /** Axis to resize along */
  direction: 'horizontal' | 'vertical'
  /** Called with pixel delta on each move; parent owns the clamping */
  onResize: (delta: number) => void
  /** Called once on pointer-up after a drag; parent persists if needed. */
  onResizeEnd?: () => void
  /** Extra CSS class to apply to the handle element */
  class?: string
  /** Optional accessible label; defaults based on resize direction */
  ariaLabel?: string
  /** Current size in pixels (exposed as aria-valuenow for focusable separator a11y) */
  valueNow?: number
  /** Minimum size in pixels (exposed as aria-valuemin) */
  valueMin?: number
  /** Maximum size in pixels (exposed as aria-valuemax) */
  valueMax?: number
}

const ariaPx = (value: number | undefined): number | undefined =>
  value !== undefined && Number.isFinite(value) ? Math.round(value) : undefined

export const ResizeHandle: Component<ResizeHandleProps> = (props) => {
  const isH = () => props.direction === 'horizontal'

  const onMouseDown = (startEvent: MouseEvent) => {
    startEvent.preventDefault()
    document.body.style.cursor = isH() ? 'col-resize' : 'row-resize'
    document.body.style.userSelect = 'none'

    let prev = isH() ? startEvent.clientX : startEvent.clientY

    const onMove = (e: MouseEvent) => {
      const curr = isH() ? e.clientX : e.clientY
      props.onResize(curr - prev)
      prev = curr
    }

    const onUp = () => {
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      props.onResizeEnd?.()
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 48 : 16
    let delta = 0
    if (isH()) {
      if (event.key === 'ArrowRight') delta = step
      else if (event.key === 'ArrowLeft') delta = -step
    } else {
      if (event.key === 'ArrowDown') delta = step
      else if (event.key === 'ArrowUp') delta = -step
    }
    if (delta === 0) return
    event.preventDefault()
    props.onResize(delta)
    props.onResizeEnd?.()
  }

  return (
    <div
      class={`resize-handle resize-handle--${isH() ? 'h' : 'v'}${props.class ? ` ${props.class}` : ''}`}
      onMouseDown={onMouseDown}
      onKeyDown={onKeyDown}
      role="separator"
      tabindex={0}
      aria-label={
        props.ariaLabel ?? (isH() ? 'Resize panel horizontally' : 'Resize panel vertically')
      }
      aria-orientation={isH() ? 'vertical' : 'horizontal'}
      aria-valuenow={ariaPx(props.valueNow)}
      aria-valuemin={ariaPx(props.valueMin)}
      aria-valuemax={ariaPx(props.valueMax)}
    />
  )
}
