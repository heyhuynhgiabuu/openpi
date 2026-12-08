import type { JSX } from '@solidjs/web'

export function Badge(props: { children: JSX.Element }) {
  return <span class="badge">{props.children}</span>
}
