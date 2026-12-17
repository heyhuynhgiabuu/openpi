import { Trash2 } from '@/lib/icons'
import { Show } from 'solid-js'
import type { McpExposure, McpServerStatus } from '../../lib/ipc'
import { Button } from '../ui/button'
import { Select } from '../ui/select'
import { McpOAuthControls } from './McpOAuthControls'
import { MCP_EXPOSURE_OPTIONS } from './McpServerForm'

interface McpServerRowProps {
  server: McpServerStatus
  busy: boolean
  confirmingRemove: boolean
  onUpdate: (patch: { enabled?: boolean; exposure?: McpExposure }) => void
  onRequestRemove: () => void
  onConfirmRemove: () => void
  onCancelRemove: () => void
  onTrustWorkspace?: () => void
  onChanged?: () => void
  onError?: (message: string) => void
}

function serverDotState(server: McpServerStatus): 'is-active' | 'is-warn' | 'is-disabled' {
  if (!server.enabled) return 'is-disabled'
  if (server.blockedByTrust || server.oauthStatus === 'sign_in_required') return 'is-warn'
  return 'is-active'
}

export function McpServerRow(props: McpServerRowProps) {
  return (
    <div class={`osp-row mcp-server-row${props.server.enabled ? '' : ' is-disabled'}`}>
      <div class="osp-row-left mcp-server-info">
        <div class="mcp-server-title-row">
          <span class={`mcp-status-dot ${serverDotState(props.server)}`} aria-hidden="true" />
          <span class="mcp-server-name">{props.server.name}</span>
          <span class="mcp-pill">{props.server.scope === 'global' ? 'Global' : 'Project'}</span>
          <span class="mcp-pill">{props.server.transport === 'http' ? 'HTTP' : 'stdio'}</span>
          <Show when={props.server.oauthStatus === 'signed_in'}>
            <span class="mcp-pill mcp-pill-success">Signed in</span>
          </Show>
          <Show when={props.server.oauthStatus === 'sign_in_required'}>
            <span class="mcp-pill mcp-pill-warn">Sign in required</span>
          </Show>
          <Show when={props.server.oauthStatus === 'signing_in'}>
            <span class="mcp-pill">Signing in…</span>
          </Show>
        </div>
        <div class="mcp-server-sub">
          <Show when={props.server.origin ?? props.server.command}>
            {(target) => <code class="mcp-server-target">{target()}</code>}
          </Show>
          <Show when={!props.server.enabled}>
            <span class="mcp-server-note">Disabled</span>
          </Show>
          <Show when={props.server.blockedByTrust}>
            <span class="mcp-server-warn">Blocked until workspace is trusted</span>
          </Show>
        </div>
      </div>

      <div class="osp-row-right mcp-server-controls">
        <McpOAuthControls
          server={props.server}
          disabled={props.busy}
          onChanged={props.onChanged}
          onError={props.onError}
        />
        <Show
          when={props.server.scope === 'global'}
          fallback={
            <>
              <span class="mcp-pill">{props.server.exposure}</span>
              <span class={`mcp-pill ${props.server.blockedByTrust ? 'mcp-pill-warn' : ''}`}>
                {props.server.blockedByTrust
                  ? 'Untrusted'
                  : !props.server.enabled
                    ? 'Disabled'
                    : 'Read-only'}
              </span>
              <Show when={props.server.blockedByTrust && props.onTrustWorkspace}>
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  onClick={() => props.onTrustWorkspace?.()}
                >
                  Trust workspace
                </Button>
              </Show>
            </>
          }
        >
          <Select
            value={props.server.exposure}
            options={MCP_EXPOSURE_OPTIONS}
            ariaLabel={`Exposure for ${props.server.name}`}
            disabled={props.busy}
            onChange={(exposure) => props.onUpdate({ exposure })}
            class="min-w-[112px]"
          />
          <button
            type="button"
            role="switch"
            aria-checked={props.server.enabled ? 'true' : 'false'}
            aria-label={
              props.server.enabled ? `Disable ${props.server.name}` : `Enable ${props.server.name}`
            }
            title={props.server.enabled ? 'Disable server' : 'Enable server'}
            class={`osp-toggle${props.server.enabled ? ' is-on' : ''}`}
            disabled={props.busy}
            onClick={() => props.onUpdate({ enabled: !props.server.enabled })}
          >
            <span class="osp-toggle-thumb" />
          </button>
          <Show
            when={props.confirmingRemove}
            fallback={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                class="mcp-remove-btn"
                aria-label={`Remove ${props.server.name}`}
                title="Remove server"
                disabled={props.busy}
                onClick={props.onRequestRemove}
              >
                <Trash2 size={13} />
              </Button>
            }
          >
            <Button
              type="button"
              variant="danger"
              size="sm"
              disabled={props.busy}
              onClick={props.onConfirmRemove}
            >
              Confirm
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={props.busy}
              onClick={props.onCancelRemove}
            >
              Cancel
            </Button>
          </Show>
        </Show>
      </div>
    </div>
  )
}
