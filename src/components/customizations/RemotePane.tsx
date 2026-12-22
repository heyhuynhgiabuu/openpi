import { createMemo, Show } from 'solid-js'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import { NetworkProxySection } from './NetworkProxySection'
import { RemoteSection } from './RemoteSection'
import { SettingsPageHeader } from './SettingsPageHeader'

interface RemotePaneProps {
  highlightedSectionId: string | null
  onError: (message: string) => void
}

export function RemotePane(props: RemotePaneProps) {
  const canManageHost = createMemo(() => runtimeCapabilities().canManageRemoteHost)
  const subtitle = createMemo(() =>
    canManageHost()
      ? 'Manage mobile companion access and inspect active HTTP/HTTPS proxy settings.'
      : 'Inspect and revoke paired devices connected to this daemon.'
  )
  return (
    <div class="osp-root">
      <SettingsPageHeader title="Remote & Network" subtitle={subtitle()} />

      <RemoteSection
        highlighted={props.highlightedSectionId === 'remote'}
        onError={props.onError}
      />

      <Show when={canManageHost()}>
        <NetworkProxySection
          highlighted={props.highlightedSectionId === 'network-proxy'}
          onError={props.onError}
        />
      </Show>

      <div class="osp-footer">
        {canManageHost()
          ? 'Remote access stays off unless enabled here or served by openpi-daemon behind HTTPS.'
          : 'New device pairing codes can only be minted locally on the daemon host.'}
      </div>
    </div>
  )
}
