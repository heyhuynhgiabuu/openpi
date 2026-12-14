import { FolderOpen, TerminalSquare } from '@/lib/icons'
import { Show } from 'solid-js'
import { OpenPiLogo } from './ui/logo'

type WelcomeProps = {
  appName: string
  appVersionLabel: string | null
  error: string | null
  onOpen: () => void
  onOpenSshWorkspace?: () => void
}

export function Welcome(props: WelcomeProps) {
  return (
    <div class="welcome-screen">
      <div class="welcome-logo-stage">
        <OpenPiLogo class="welcome-logo" aria-label="OpenPi" />
        <span class="welcome-logo-scan" aria-hidden="true" />
      </div>
      <div class="eyebrow">{props.appName}</div>
      <h1>A desktop workbench for Pi coding agent</h1>
      <p>Local-first sessions, model controls, and recoverable agent state.</p>

      <div class="welcome-actions">
        <button type="button" class="button-primary" onClick={props.onOpen}>
          <FolderOpen size={15} /> Open workspace
        </button>
        <Show when={props.onOpenSshWorkspace}>
          <button type="button" class="welcome-ssh-link" onClick={props.onOpenSshWorkspace}>
            <TerminalSquare size={14} /> Connect via SSH
          </button>
        </Show>
      </div>

      <Show when={props.error}>
        <div class="error-banner">{props.error}</div>
      </Show>
      <Show when={props.appVersionLabel}>
        {(versionLabel) => <span class="welcome-version">{versionLabel()}</span>}
      </Show>
    </div>
  )
}
