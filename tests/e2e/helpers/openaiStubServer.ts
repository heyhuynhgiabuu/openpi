import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { z } from 'zod'

const chatRequestSchema = z
  .object({
    messages: z.array(
      z.object({ role: z.string(), content: z.unknown().optional() }).passthrough()
    ),
  })
  .passthrough()

export interface RecordedChatRequest {
  hasToolResult: boolean
  rawBody: string
}

export interface OpenAiStubHandle {
  baseUrl: string
  requests: RecordedChatRequest[]
  close: () => Promise<void>
}

function sseChunk(payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify(payload)}\n\n`
}

/**
 * Ephemeral `127.0.0.1` OpenAI Chat Completions SSE server for deterministic Electron E2E tests.
 * Turn 1 emits a `write` tool call targeting `outsideFilePath`; Turn 2 (once a `role: "tool"`
 * message appears) emits the assembled completion token without any live API keys.
 */
export async function startOpenAiStubServer(options: {
  outsideFilePath: string
  outsideFileContent: string
  completionHalves: readonly [string, string]
}): Promise<OpenAiStubHandle> {
  const requests: RecordedChatRequest[] = []
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(404).end('not found')
      return
    }
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8')
      let hasToolResult = false
      try {
        const parsed = chatRequestSchema.safeParse(JSON.parse(rawBody))
        if (parsed.success) {
          hasToolResult = parsed.data.messages.some((m) => m.role === 'tool')
        }
      } catch {
        hasToolResult = false
      }
      requests.push({ hasToolResult, rawBody })

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })
      const id = `chatcmpl-e2e-${requests.length}`
      const created = Math.floor(Date.now() / 1000)

      if (!hasToolResult) {
        const argsJson = JSON.stringify({
          path: options.outsideFilePath,
          content: options.outsideFileContent,
        })
        res.write(
          sseChunk({
            id,
            object: 'chat.completion.chunk',
            created,
            model: 'stub-model',
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_e2e_write_1',
                      type: 'function',
                      function: { name: 'write', arguments: argsJson },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          })
        )
        res.write(
          sseChunk({
            id,
            object: 'chat.completion.chunk',
            created,
            model: 'stub-model',
            choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
            usage: { prompt_tokens: 40, completion_tokens: 15, total_tokens: 55 },
          })
        )
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      const [partA, partB] = options.completionHalves
      res.write(
        sseChunk({
          id,
          object: 'chat.completion.chunk',
          created,
          model: 'stub-model',
          choices: [
            { index: 0, delta: { role: 'assistant', content: partA }, finish_reason: null },
          ],
        })
      )
      res.write(
        sseChunk({
          id,
          object: 'chat.completion.chunk',
          created,
          model: 'stub-model',
          choices: [{ index: 0, delta: { content: partB }, finish_reason: null }],
        })
      )
      res.write(
        sseChunk({
          id,
          object: 'chat.completion.chunk',
          created,
          model: 'stub-model',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 60, completion_tokens: 12, total_tokens: 72 },
        })
      )
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      }),
  }
}

export async function startLocalSiteServer(): Promise<{
  url: string
  getHits: () => number
  close: () => Promise<void>
}> {
  let hits = 0
  const server = http.createServer((_req, res) => {
    hits += 1
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><title>OpenPi E2E Localhost</title><h1>LOCALHOST_OK</h1>')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${addr.port}/`,
    getHits: () => hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      }),
  }
}
