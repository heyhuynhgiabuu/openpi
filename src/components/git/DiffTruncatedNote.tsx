import { Show } from 'solid-js'

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.round(bytes / 1024)} KB`
}

/** Says that an oversize file or diff preview is only its first part, outside the diff itself. */
export function DiffTruncatedNote(props: {
  bytes: number | undefined
  kind?: 'untracked' | 'diff'
}) {
  return (
    <Show when={props.bytes}>
      {(bytes) => (
        <p class="diff-truncated-note" role="note">
          {props.kind === 'diff'
            ? `Showing the start of this ${formatSize(bytes())} file's diff.`
            : `Showing the start of this ${formatSize(bytes())} file. Staging adds the whole file.`}
        </p>
      )}
    </Show>
  )
}
