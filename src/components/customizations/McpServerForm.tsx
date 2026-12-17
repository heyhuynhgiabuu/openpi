import { createSignal, Show } from 'solid-js'
import type { McpExposure, McpSaveServerRequest } from '../../lib/ipc'

interface McpServerFormProps {
  onSaved: () => void
  onCancel: () => void
}

function parseKeyValueLines(
  raw: string,
  separator: '=' | ':'
): { ok: true; record?: Record<string, string> } | { ok: false; error: string } {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (lines.length === 0) return { ok: true }
  const record: Record<string, string> = {}
  for (const line of lines) {
    const idx = line.indexOf(separator)
    if (idx <= 0) {
      return {
        ok: false,
        error:
          separator === '='
            ? 'Each environment variable must use KEY=VALUE format.'
            : 'Each HTTP header must use Header-Name: value format.',
      }
    }
    const key = line.slice(0, idx).trim()
    const value = line.slice(idx + 1).trim()
    if (!key) {
      return { ok: false, error: 'Keys cannot be empty.' }
    }
    record[key] = value
  }
  return { ok: true, record }
}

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
    }
  }

  return (
    <form class="mcp-form" onSubmit={(e) => void handleSubmit(e)}>
      <div class="mcp-form-row">
        <label class="mcp-form-field">
          <span>Server name</span>
          <input
            type="text"
            value={name()}
            onInput={(e) => setName(e.currentTarget.value)}
            placeholder="e.g. github"
            required
          />
        </label>
        <label class="mcp-form-field">
          <span>Transport</span>
          <select
            value={transport()}
            onChange={(e) => setTransport(e.currentTarget.value as 'stdio' | 'http')}
          >
            <option value="stdio">Local stdio</option>
            <option value="http">Remote HTTP</option>
          </select>
        </label>
        <label class="mcp-form-field">
          <span>Exposure</span>
          <select
            value={exposure()}
            onChange={(e) => setExposure(e.currentTarget.value as McpExposure)}
          >
            <option value="codemode">codemode</option>
            <option value="deferred">deferred</option>
            <option value="direct">direct</option>
            <option value="hidden">hidden</option>
          </select>
        </label>
      </div>

      <Show
        when={transport() === 'stdio'}
        fallback={
          <>
            <label class="mcp-form-field">
              <span>Server URL</span>
              <input
                type="url"
                value={url()}
                onInput={(e) => setUrl(e.currentTarget.value)}
                placeholder="https://mcp.example.com/mcp"
                required
              />
            </label>
            <label class="mcp-form-field">
              <span>HTTP headers (optional, one Header: Value per line)</span>
              <textarea
                rows={2}
                value={headersText()}
                onInput={(e) => setHeadersText(e.currentTarget.value)}
                placeholder="Authorization: Bearer ..."
              />
            </label>
          </>
        }
      >
        <div class="mcp-form-row">
          <label class="mcp-form-field">
            <span>Command</span>
            <input
              type="text"
              value={command()}
              onInput={(e) => setCommand(e.currentTarget.value)}
              placeholder="e.g. npx"
              required
            />
          </label>
          <label class="mcp-form-field">
            <span>Working directory (optional)</span>
            <input
              type="text"
              value={cwd()}
              onInput={(e) => setCwd(e.currentTarget.value)}
              placeholder="/path/to/dir"
            />
          </label>
        </div>
        <label class="mcp-form-field">
          <span>Arguments (optional, one per line)</span>
          <textarea
            rows={2}
            value={argsText()}
            onInput={(e) => setArgsText(e.currentTarget.value)}
            placeholder="-y&#10;@modelcontextprotocol/server-filesystem"
          />
        </label>
        <label class="mcp-form-field">
          <span>Environment variables (optional, one KEY=VALUE per line)</span>
          <textarea
            rows={2}
            value={envText()}
            onInput={(e) => setEnvText(e.currentTarget.value)}
            placeholder="GITHUB_TOKEN=..."
          />
        </label>
      </Show>

      <Show when={error()}>
        {(msg) => (
          <div class="mcp-form-error" role="alert">
            {msg()}
          </div>
        )}
      </Show>

      <div class="mcp-form-actions">
        <button type="submit" class="osp-btn osp-btn-primary" disabled={saving()}>
          {saving() ? 'Saving…' : 'Save server'}
        </button>
        <button type="button" class="osp-btn" onClick={() => props.onCancel()} disabled={saving()}>
          Cancel
        </button>
      </div>
    </form>
  )
}
