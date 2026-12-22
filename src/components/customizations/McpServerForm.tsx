import { createSignal, Show } from 'solid-js'
import { runtimeCapabilities } from '../../lib/daemon/runtimeCapabilities'
import type { McpExposure, McpSaveServerRequest } from '../../lib/ipc'
import { Button } from '../ui/button'
import { Select, type SelectOption } from '../ui/select'
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs'
import { McpStdioConfirmDialog, type McpStdioConfirmTarget } from './McpStdioConfirmDialog'
import { parseKeyValueLines } from './mcpFormHelpers'

interface McpServerFormProps {
  onSaved: () => void
  onCancel: () => void
}

export const MCP_EXPOSURE_OPTIONS: readonly SelectOption<McpExposure>[] = [
  { value: 'codemode', label: 'Codemode' },
  { value: 'deferred', label: 'Deferred' },
  { value: 'direct', label: 'Direct' },
  { value: 'hidden', label: 'Hidden' },
]

export function McpServerForm(props: McpServerFormProps) {
  const [transport, setTransport] = createSignal<'stdio' | 'http'>('stdio')
  const [name, setName] = createSignal('')
  const [exposure, setExposure] = createSignal<McpExposure>('codemode')
  const [command, setCommand] = createSignal('')
  const [argsText, setArgsText] = createSignal('')
  const [cwd, setCwd] = createSignal('')
  const [envText, setEnvText] = createSignal('')
  const [url, setUrl] = createSignal('')
  const [headersText, setHeadersText] = createSignal('')
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [pendingPayload, setPendingPayload] = createSignal<McpSaveServerRequest | null>(null)
  const [confirmTarget, setConfirmTarget] = createSignal<McpStdioConfirmTarget | null>(null)

  const commitSave = async (payload: McpSaveServerRequest) => {
    setSaving(true)
    try {
      const result = await window.openpi.saveMcpServer(payload)
      if (result.ok) {
        props.onSaved()
        return
      }
      if (result.cancelled) return
      setError(result.error ?? 'Failed to save MCP server.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save MCP server.')
    } finally {
      setSaving(false)
      setPendingPayload(null)
      setConfirmTarget(null)
    }
  }

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault()
    setError(null)

    const trimmedName = name().trim()
    if (!trimmedName) {
      setError('Server name is required.')
      return
    }

    let payload: McpSaveServerRequest
    if (transport() === 'stdio') {
      const trimmedCommand = command().trim()
      if (!trimmedCommand) {
        setError('Command is required for stdio MCP servers.')
        return
      }
      const envParsed = parseKeyValueLines(envText(), '=')
      if (!envParsed.ok) {
        setError(envParsed.error)
        return
      }
      const args = argsText()
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
      const stdioPayload: Extract<McpSaveServerRequest, { transport: 'stdio' }> = {
        transport: 'stdio',
        name: trimmedName,
        command: trimmedCommand,
        exposure: exposure(),
        enabled: true,
      }
      if (args.length > 0) stdioPayload.args = args
      if (cwd().trim()) stdioPayload.cwd = cwd().trim()
      if (envParsed.record) stdioPayload.env = envParsed.record
      payload = stdioPayload
    } else {
      const trimmedUrl = url().trim()
      if (!trimmedUrl) {
        setError('Server URL is required for HTTP MCP servers.')
        return
      }
      const headersParsed = parseKeyValueLines(headersText(), ':')
      if (!headersParsed.ok) {
        setError(headersParsed.error)
        return
      }
      const httpPayload: Extract<McpSaveServerRequest, { transport: 'http' }> = {
        transport: 'http',
        name: trimmedName,
        url: trimmedUrl,
        exposure: exposure(),
        enabled: true,
      }
      if (headersParsed.record) httpPayload.headers = headersParsed.record
      payload = httpPayload
    }

    if (runtimeCapabilities().isWebMode && payload.transport === 'stdio') {
      setPendingPayload(payload)
      setConfirmTarget({
        title: 'Add local MCP server',
        name: payload.name,
        command: payload.command,
        args: payload.args,
        cwd: payload.cwd,
        actionNote:
          'This will be saved to ~/.pi/agent/mcp.json and run as a local process on the daemon host across restarts.',
      })
      return
    }
    await commitSave(payload)
  }

  return (
    <form class="mcp-form" onSubmit={(e) => void handleSubmit(e)}>
      <div class="mcp-form-header">
        <Tabs
          value={transport()}
          onChange={(next) => {
            if (next === 'stdio' || next === 'http') setTransport(next)
          }}
        >
          <TabsList aria-label="MCP transport">
            <TabsTrigger value="stdio">Local stdio</TabsTrigger>
            <TabsTrigger value="http">Remote HTTP</TabsTrigger>
          </TabsList>
        </Tabs>

        <div class="mcp-form-exposure">
          <span class="mcp-form-label">Exposure</span>
          <Select
            value={exposure()}
            options={MCP_EXPOSURE_OPTIONS}
            ariaLabel="New server exposure"
            onChange={setExposure}
            class="min-w-[116px]"
          />
        </div>
      </div>

      <div class="mcp-form-grid">
        <label class="mcp-form-field">
          <span class="mcp-form-label">Server name</span>
          <input
            type="text"
            class="mcp-form-input"
            value={name()}
            onInput={(e) => setName(e.currentTarget.value)}
            placeholder="e.g. github"
            required
          />
        </label>

        <Show
          when={transport() === 'stdio'}
          fallback={
            <label class="mcp-form-field">
              <span class="mcp-form-label">Server URL</span>
              <input
                type="url"
                class="mcp-form-input mcp-form-mono"
                value={url()}
                onInput={(e) => setUrl(e.currentTarget.value)}
                placeholder="https://mcp.example.com/mcp"
                required
              />
            </label>
          }
        >
          <label class="mcp-form-field">
            <span class="mcp-form-label">Command</span>
            <input
              type="text"
              class="mcp-form-input mcp-form-mono"
              value={command()}
              onInput={(e) => setCommand(e.currentTarget.value)}
              placeholder="e.g. npx"
              required
            />
          </label>
        </Show>
      </div>

      <Show
        when={transport() === 'stdio'}
        fallback={
          <label class="mcp-form-field">
            <span class="mcp-form-label">HTTP headers (optional, one Header: Value per line)</span>
            <textarea
              rows={2}
              class="mcp-form-textarea mcp-form-mono"
              value={headersText()}
              onInput={(e) => setHeadersText(e.currentTarget.value)}
              placeholder="Authorization: Bearer ..."
            />
          </label>
        }
      >
        <label class="mcp-form-field">
          <span class="mcp-form-label">Working directory (optional)</span>
          <input
            type="text"
            class="mcp-form-input mcp-form-mono"
            value={cwd()}
            onInput={(e) => setCwd(e.currentTarget.value)}
            placeholder="/path/to/dir"
          />
        </label>
        <div class="mcp-form-grid">
          <label class="mcp-form-field">
            <span class="mcp-form-label">Arguments (optional, one per line)</span>
            <textarea
              rows={2}
              class="mcp-form-textarea mcp-form-mono"
              value={argsText()}
              onInput={(e) => setArgsText(e.currentTarget.value)}
              placeholder={'-y\n@modelcontextprotocol/server-filesystem'}
            />
          </label>
          <label class="mcp-form-field">
            <span class="mcp-form-label">Environment variables (optional, KEY=VALUE)</span>
            <textarea
              rows={2}
              class="mcp-form-textarea mcp-form-mono"
              value={envText()}
              onInput={(e) => setEnvText(e.currentTarget.value)}
              placeholder="GITHUB_TOKEN=..."
            />
          </label>
        </div>
      </Show>

      <Show when={error()}>
        {(msg) => (
          <div class="mcp-form-error" role="alert">
            {msg()}
          </div>
        )}
      </Show>

      <div class="mcp-form-actions">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => props.onCancel()}
          disabled={saving()}
        >
          Cancel
        </Button>
        <Button type="submit" variant="default" size="sm" disabled={saving()}>
          {saving() ? 'Saving…' : 'Save server'}
        </Button>
      </div>
      <McpStdioConfirmDialog
        target={confirmTarget()}
        busy={saving()}
        onCancel={() => {
          setPendingPayload(null)
          setConfirmTarget(null)
        }}
        onConfirm={() => {
          const payload = pendingPayload()
          if (payload) void commitSave(payload)
        }}
      />
    </form>
  )
}
