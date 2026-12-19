import { NetworkProxySection } from './NetworkProxySection'
import { RemoteSection } from './RemoteSection'
import { SettingsPageHeader } from './SettingsPageHeader'

interface RemotePaneProps {
  highlightedSectionId: string | null
  onError: (message: string) => void
}

export function RemotePane(props: RemotePaneProps) {
  return (
    <div class="osp-root">
      <SettingsPageHeader
        title="Remote & Network"
        subtitle="Manage mobile companion access and inspect active HTTP/HTTPS proxy settings."
      />

      <RemoteSection
        highlighted={props.highlightedSectionId === 'remote'}
        onError={props.onError}
      />

      <NetworkProxySection
        highlighted={props.highlightedSectionId === 'network-proxy'}
        onError={props.onError}
      />

      <div class="osp-footer">
        Mobile companion runs on your local network or tailnet and stays off unless enabled here.
      </div>
    </div>
  )
}
