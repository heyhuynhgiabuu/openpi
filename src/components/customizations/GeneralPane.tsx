import { Show } from 'solid-js'
import { runtimeCapabilities, triggerWebUnpair } from '../../lib/daemon/runtimeCapabilities'
import { DISPLAY_PREFERENCES } from '../../lib/displayPreferences'
import { BooleanPreferenceSection } from './BooleanPreferenceSection'
import { DiagnosticsSection } from './DiagnosticsSection'
import { SettingsPageHeader } from './SettingsPageHeader'
import { UpdateSection } from './UpdateSection'
import { useGeneralUpdatesState } from './useGeneralUpdatesState'

interface GeneralPaneProps {
  appVersionLabel: string | null
  highlightedSectionId: string | null
  onError: (message: string) => void
}

export function GeneralPane(props: GeneralPaneProps) {
  const state = useGeneralUpdatesState(props.onError)

  return (
    <div class="osp-root">
      <SettingsPageHeader
        title="General"
        subtitle="Configure timeline display, updates, diagnostics, and app info."
      />

      <Show when={!state.loading()} fallback={<div class="osp-loading">Loading…</div>}>
        <BooleanPreferenceSection
          title="Timeline"
          sectionId="timeline"
          highlighted={props.highlightedSectionId === 'timeline'}
          items={DISPLAY_PREFERENCES}
          values={state.prefs()}
          savedKey={state.savedKey()}
          onSave={state.saveValue}
          onReset={state.resetValue}
        />

        <Show when={runtimeCapabilities().canUpdateApp}>
          <UpdateSection
            updatePrefs={state.updatePrefs()}
            savedKey={state.savedKey()}
            updateStatus={state.updateStatus()}
            checkingUpdates={state.checkingUpdates()}
            installingUpdate={state.installingUpdate()}
            installOutput={state.installOutput()}
            highlighted={props.highlightedSectionId === 'updates'}
            onToggle={state.saveUpdateValue}
            onReset={state.resetUpdateValue}
            onCheck={state.checkForUpdates}
            onInstall={state.installUpdate}
          />
        </Show>

        <Show when={runtimeCapabilities().isWebMode}>
          <section class="osp-section" data-setting-section="daemon-connection">
            <h2 class="osp-section-head">Daemon Connection</h2>
            <div class="osp-card">
              <div class="osp-row osp-row-last">
                <div class="osp-row-left">
                  <div class="osp-row-name">
                    <span>Connected host</span>
                    <span
                      class={`mcp-pill ${runtimeCapabilities().controlEnabled ? 'mcp-pill-success' : 'mcp-pill-warn'}`}
                    >
                      {runtimeCapabilities().controlEnabled ? 'Control enabled' : 'Read-only'}
                    </span>
                  </div>
                  <div class="osp-row-desc">
                    {typeof window !== 'undefined' ? window.location.origin : ''}
                  </div>
                </div>
                <div class="osp-row-right">
                  <button
                    type="button"
                    class="osp-action-btn osp-action-btn-danger"
                    onClick={() => triggerWebUnpair()}
                  >
                    Sign out / Unpair
                  </button>
                </div>
              </div>
            </div>
          </section>
        </Show>

        <DiagnosticsSection
          diagnosticsOutput={state.diagnosticsOutput()}
          copyingDiagnostics={state.copyingDiagnostics()}
          savedKey={state.savedKey()}
          highlighted={props.highlightedSectionId === 'diagnostics'}
          onCopy={state.copyDiagnostics}
        />

        <section
          class={`osp-section${props.highlightedSectionId === 'version' ? ' is-search-highlight' : ''}`}
          data-setting-section="version"
        >
          <h2 class="osp-section-head">Version</h2>
          <div class="osp-card">
            <div class="osp-row osp-row-last">
              <div class="osp-row-left">
                <div class="osp-row-name">App version</div>
              </div>
              <div class="osp-row-right">
                <span class="osp-mono-val">{props.appVersionLabel ?? 'dev'}</span>
              </div>
            </div>
          </div>
        </section>
      </Show>

      <div class="osp-footer">
        Desktop timeline and update preferences are stored locally in OpenPi.
      </div>
    </div>
  )
}
