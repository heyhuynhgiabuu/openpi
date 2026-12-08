import { Popover as KPopover } from '@kobalte/core/popover'
import type { JSX } from '@solidjs/web'
import type { Component } from 'solid-js'
import { cn } from '@/lib/utils'

export const Popover = KPopover
export const PopoverTrigger = KPopover.Trigger

export const PopoverContent: Component<{ class?: string; children: JSX.Element }> = (props) => (
  <KPopover.Portal>
    <KPopover.Content
      class={cn(
        'z-50 rounded-[var(--r-lg)] border border-[var(--hairline-strong)] bg-[var(--surface-card)] p-3 text-[var(--ink)] outline-none',
        props.class
      )}
    >
      {props.children}
    </KPopover.Content>
  </KPopover.Portal>
)
