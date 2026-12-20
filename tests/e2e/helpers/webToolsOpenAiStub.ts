import fs from 'node:fs'
import http from 'node:http'
import type net from 'node:net'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type tls from 'node:tls'
import { z } from 'zod'

const messageSchema = z
  .object({
    role: z.string(),
    content: z.unknown().optional(),
  })
  .passthrough()

const toolDefSchema = z
  .object({
    function: z.object({ name: z.string() }).passthrough().optional(),
    name: z.string().optional(),
  })
  .passthrough()

const chatRequestSchema = z
  .object({
    messages: z.array(messageSchema),
    tools: z.array(toolDefSchema).optional(),
  })
  .passthrough()

export interface RecordedWebOpenAiRequest {
  toolNames: string[]
  lastUserText: string
  toolResultContentsAfterLastUser: string[]
}

export function readWebToolsDb(dbPath: string, provider: string, hostPattern: string) {
  if (!fs.existsSync(dbPath)) {
    return {
      hasCredTable: false,
      credCount: 0,
      payload: null as Uint8Array | null,
      localAllowCount: 0,
    }
  }
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const tbl = db
      .prepare(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'web_search_credentials'"
      )
      .get()
    let credCount = 0
    let payload: Uint8Array | null = null
    if (tbl !== undefined) {
      // SAFETY: SQLite count(*) returns numeric column `cnt`; payload is BLOB stored by WebSearchStore.
      const cntRow = db.prepare('SELECT count(*) AS cnt FROM web_search_credentials').get() as
        | { cnt: number }
        | undefined
      credCount = Number(cntRow?.cnt ?? 0)
      // SAFETY: WebSearchStore writes BLOB `payload` keyed by `provider`.
      const row = db
        .prepare('SELECT payload FROM web_search_credentials WHERE provider = ?')
        .get(provider) as { payload: Uint8Array } | undefined
      payload = row?.payload ?? null
    }
    // SAFETY: SQLite count(*) returns numeric column `cnt`.
    const ruleRow = db
      .prepare(
        "SELECT count(*) AS cnt FROM permission_rules WHERE scope = 'local' AND category = 'network_host' AND action = 'allow' AND pattern = ?"
      )
      .get(hostPattern) as { cnt: number } | undefined
    return {
      hasCredTable: tbl !== undefined,
      credCount,
      payload,
      localAllowCount: Number(ruleRow?.cnt ?? 0),
    }
  } finally {
    db.close()
  }
}

export function addressPort(server: net.Server | http.Server | tls.Server): number {
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('Expected bound TCP port')
  return addr.port
}

export function closeServer(server: net.Server | http.Server | tls.Server): Promise<void> {
  return new Promise((resolve) => {
    if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') {
      server.closeAllConnections()
    }
    server.close(() => resolve())
  })
}

function extractText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => {
      if (typeof part !== 'object' || part === null) return ''
      const text = 'text' in part ? part.text : undefined
      return typeof text === 'string' ? text : ''
    })
    .join('\n')
}

function sseChunk(id: string, created: number, choices: unknown[], usage?: unknown): string {
  const payload = usage
    ? { id, object: 'chat.completion.chunk', created, model: 'stub-model', choices, usage }
    : { id, object: 'chat.completion.chunk', created, model: 'stub-model', choices }
  return `data: ${JSON.stringify(payload)}\n\n`
}

function writeToolCallStream(
  res: http.ServerResponse,
  id: string,
  callId: string,
  toolName: string,
  args: Record<string, unknown>
): void {
  const created = Math.floor(Date.now() / 1000)
  const toolCall = {
    index: 0,
    id: callId,
    type: 'function',
    function: { name: toolName, arguments: JSON.stringify(args) },
  }
  res.write(
    sseChunk(id, created, [
      {
        index: 0,
        delta: { role: 'assistant', content: null, tool_calls: [toolCall] },
        finish_reason: null,
      },
    ])
  )
  res.write(
    sseChunk(id, created, [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], {
      prompt_tokens: 40,
      completion_tokens: 16,
      total_tokens: 56,
    })
  )
  res.end('data: [DONE]\n\n')
}

function writeTextStream(res: http.ServerResponse, id: string, halves: [string, string]): void {
  const created = Math.floor(Date.now() / 1000)
  res.write(
    sseChunk(id, created, [
      { index: 0, delta: { role: 'assistant', content: halves[0] }, finish_reason: null },
    ])
  )
  res.write(
    sseChunk(id, created, [{ index: 0, delta: { content: halves[1] }, finish_reason: null }])
  )
  res.write(
    sseChunk(id, created, [{ index: 0, delta: {}, finish_reason: 'stop' }], {
      prompt_tokens: 50,
      completion_tokens: 10,
      total_tokens: 60,
    })
  )
  res.end('data: [DONE]\n\n')
}

export function seedWebToolsAgentConfig(agentDir: string, baseUrl: string): void {
  fs.mkdirSync(agentDir, { recursive: true })
  fs.writeFileSync(
    path.join(agentDir, 'models.json'),
    JSON.stringify({
      providers: {
        'e2e-stub': {
          name: 'E2E Stub',
          baseUrl,
          api: 'openai-completions',
          apiKey: '$OPENPI_E2E_STUB_KEY',
          models: [
            { id: 'stub-model', name: 'Stub Model', contextWindow: 128000, maxTokens: 4096 },
          ],
        },
      },
    })
  )
  fs.writeFileSync(
    path.join(agentDir, 'settings.json'),
    JSON.stringify({ defaultProvider: 'e2e-stub', defaultModel: 'stub-model' })
  )
}

export async function startWebToolsOpenAiStub() {
  const requests: RecordedWebOpenAiRequest[] = []
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(404).end('not found')
      return
    }
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8')
      let rawJson: unknown
      try {
        rawJson = JSON.parse(rawBody)
      } catch {
        res.writeHead(400).end('invalid json')
        return
      }
      const parsed = chatRequestSchema.safeParse(rawJson)
      const messages = parsed.success ? parsed.data.messages : []
      const toolNames = (parsed.success ? (parsed.data.tools ?? []) : [])
        .map((t) => t.function?.name ?? t.name ?? '')
        .filter((name) => name.length > 0)
      let lastUserIdx = -1
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === 'user') {
          lastUserIdx = i
          break
        }
      }
      const lastUserText = lastUserIdx >= 0 ? extractText(messages[lastUserIdx]?.content) : ''
      const toolResultContentsAfterLastUser =
        lastUserIdx >= 0
          ? messages
              .slice(lastUserIdx + 1)
              .filter((m) => m.role === 'tool')
              .map((m) => extractText(m.content))
          : []
      requests.push({ toolNames, lastUserText, toolResultContentsAfterLastUser })

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })
      const id = `chatcmpl-web-e2e-${requests.length}`
      const hasResult = toolResultContentsAfterLastUser.length > 0
      if (lastUserText.includes('FETCH_DOCS')) {
        if (!hasResult) {
          writeToolCallStream(res, id, 'call_web_fetch_1', 'web_fetch', {
            url: 'https://docs.e2e.test/guide',
          })
          return
        }
        writeTextStream(res, id, ['FETCH_TLS_', 'VERIFIED'])
        return
      }
      if (lastUserText.includes('SEARCH_LIVE')) {
        if (!hasResult) {
          writeToolCallStream(res, id, 'call_web_search_1', 'web_search', {
            query: 'openpi e2e live',
            maxResults: 3,
          })
          return
        }
        writeTextStream(res, id, ['SEARCH_SAFE_', 'VERIFIED'])
        return
      }
      if (lastUserText.includes('SEARCH_REDIRECT')) {
        if (!hasResult) {
          writeToolCallStream(res, id, 'call_web_search_2', 'web_search', {
            query: 'redirect probe',
            maxResults: 3,
          })
          return
        }
        writeTextStream(res, id, ['REDIRECT_BLOCK_', 'VERIFIED'])
        return
      }
      writeTextStream(res, id, ['UNKNOWN_', 'PROMPT'])
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = addressPort(server)
  return { baseUrl: `http://127.0.0.1:${port}/v1`, requests, close: () => closeServer(server) }
}
