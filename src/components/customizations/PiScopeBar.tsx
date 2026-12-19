import { FolderOpen, Globe } from '@/lib/icons'
import type { PiSettingsScope } from './usePiSettingsState'

interface PiScopeBarProps {
  scope: PiSettingsScope
  hasCwd: boolean
  pathLabel: string
  onScopeChange: (scope: PiSettingsScope) => void
}

export function PiScopeBar(props: PiScopeBarProps) {
  return (
    <div class="osp-scope-row">
      <div class="osp-scope-tabs" role="tablist" aria-label="Pi settings scope">
        <button
          type="button"
          role="tab"
          aria-selected={props.scope === 'global' ? 'true' : 'false'}
          class={`osp-scope-btn${props.scope === 'global' ? ' is-active' : ''}`}
          onClick={() => props.onScopeChange('global')}
        >
          <Globe size={11} />
          Global
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={props.scope === 'project' ? 'true' : 'false'}
          class={`osp-scope-btn${props.scope === 'project' ? ' is-active' : ''}`}
          onClick={() => props.onScopeChange('project')}
          disabled={!props.hasCwd}
          title={!props.hasCwd ? 'Open a workspace to access project settings' : undefined}
        >
          <FolderOpen size={11} />
          Project
        </button>
      </div>
      <span class="osp-path" title={props.pathLabel}>
        {props.pathLabel}
      </span>
    </div>
  )
}
