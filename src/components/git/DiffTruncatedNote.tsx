import { Show } from 'solid-js'

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.round(bytes / 1024)} KB`
}

/** Says that a large untracked file's diff is only its first part, outside the diff itself. */
export function DiffTruncatedNote(props: { bytes: number | undefined }) {
  return (
    <Show when={props.bytes}>
      {(bytes) => (
        <p class="diff-truncated-note" role="note">
          Showing the start of this {formatSize(bytes())} file. Staging adds the whole file.
        </p>
      )}
    </Show>
  )
}
