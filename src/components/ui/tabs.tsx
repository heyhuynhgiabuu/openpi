import { Tabs as KTabs } from '@kobalte/core/tabs'
import type { JSX } from '@solidjs/web'
import type { Component } from 'solid-js'
import { omit } from 'solid-js'
import { cn } from '@/lib/utils'

export const Tabs = KTabs

export const TabsList: Component<JSX.HTMLAttributes<HTMLDivElement>> = (props) => {
  const others = omit(props, 'class')
  return (
    <KTabs.List
      class={cn(
        'inline-flex items-center gap-1 rounded-[var(--r-md)] border border-[var(--hairline)] bg-[var(--surface-soft)] p-0.5',
        props.class
      )}
      {...others}
    />
  )
}

export const TabsTrigger: Component<{ value: string; class?: string; children: JSX.Element }> = (
  props
) => (
  <KTabs.Trigger
    value={props.value}
    class={cn(
      'rounded-[var(--r-sm)] px-2.5 py-1 text-xs font-medium text-[var(--graphite)] transition-colors hover:text-[var(--ink)] data-[selected]:bg-[var(--surface-card)] data-[selected]:text-[var(--ink)]',
      props.class
    )}
  >
    {props.children}
  </KTabs.Trigger>
)

export const TabsContent: Component<{ value: string; class?: string; children: JSX.Element }> = (
  props
) => (
  <KTabs.Content value={props.value} class={cn('outline-none', props.class)}>
    {props.children}
  </KTabs.Content>
)
