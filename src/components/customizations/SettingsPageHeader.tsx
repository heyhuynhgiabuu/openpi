import type { JSX } from '@solidjs/web'
import { Show } from 'solid-js'

interface SettingsPageHeaderProps {
  title: string
  subtitle?: string
  actions?: JSX.Element
  children?: JSX.Element
}

export function SettingsPageHeader(props: SettingsPageHeaderProps) {
  return (
    <header class="osp-page-header">
      <div class="osp-page-header-top">
        <div class="osp-page-header-copy">
          <h1 class="osp-page-title">{props.title}</h1>
          <Show when={props.subtitle}>
            <p class="osp-page-subtitle">{props.subtitle}</p>
          </Show>
        </div>
        <Show when={props.actions}>
          <div class="osp-page-header-actions">{props.actions}</div>
        </Show>
      </div>
      <Show when={props.children}>{props.children}</Show>
    </header>
  )
}
