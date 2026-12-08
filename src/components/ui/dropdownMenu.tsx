import { DropdownMenu as KDropdownMenu } from '@kobalte/core/dropdown-menu'
import type { JSX } from '@solidjs/web'
import type { Component } from 'solid-js'
import { cn } from '@/lib/utils'

export const DropdownMenu = KDropdownMenu
export const DropdownMenuTrigger = KDropdownMenu.Trigger

export const DropdownMenuContent: Component<{ class?: string; children: JSX.Element }> = (
  props
) => (
  <KDropdownMenu.Portal>
    <KDropdownMenu.Content
      class={cn(
        'z-50 min-w-[10rem] rounded-[var(--r-md)] border border-[var(--hairline-strong)] bg-[var(--surface-card)] p-1 text-xs text-[var(--ink)] outline-none',
        props.class
      )}
    >
      {props.children}
    </KDropdownMenu.Content>
  </KDropdownMenu.Portal>
)

export const DropdownMenuItem: Component<{
  onSelect?: () => void
  disabled?: boolean
  class?: string
  children: JSX.Element
}> = (props) => (
  <KDropdownMenu.Item
    onSelect={props.onSelect}
    disabled={props.disabled}
    class={cn(
      'flex cursor-pointer items-center gap-2 rounded-[var(--r-sm)] px-2.5 py-1.5 text-xs text-[var(--ink)] outline-none data-[highlighted]:bg-[var(--surface-raised)] data-[disabled]:opacity-50',
      props.class
    )}
  >
    {props.children}
  </KDropdownMenu.Item>
)
