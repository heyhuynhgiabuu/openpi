import http from 'node:http'

export interface StubOpenAiServer {
  baseUrl: string
  capturedUserTexts: string[]
  close: () => Promise<void>
}

function writeSseEvent(res: http.ServerResponse, payload: Record<string, unknown>): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

function collectUserText(messages: unknown): string {
  if (!Array.isArray(messages)) return ''
  const parts: string[] = []
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue
    const rec = msg as Record<string, unknown>
    if (rec.role !== 'user') continue
    if (typeof rec.content === 'string') parts.push(rec.content)
    else if (Array.isArray(rec.content)) {
      for (const block of rec.content) {
        if (
          block &&
          typeof block === 'object' &&
          typeof (block as Record<string, unknown>).text === 'string'
        ) {
          parts.push((block as Record<string, unknown>).text as string)
        }
      }
    }
  }
  return parts.join('\n')
}

function hasToolResult(messages: unknown, callId: string): boolean {
  if (!Array.isArray(messages)) return false
  return messages.some(
    (msg) =>
      msg &&
      typeof msg === 'object' &&
      (msg as Record<string, unknown>).role === 'tool' &&
      (msg as Record<string, unknown>).tool_call_id === callId
  )
}

function emitToolCall(
  res: http.ServerResponse,
  baseChunk: Record<string, unknown>,
  callId: string,
  name: string,
  args: Record<string, unknown>
): void {
  writeSseEvent(res, {
    ...baseChunk,
    choices: [
      {
        index: 0,
        delta: {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: callId,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  })
  writeSseEvent(res, {
    ...baseChunk,
    choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
  })
}

export async function startStubOpenAiServer(options: {
  artifactTitle: string
  artifactHtml: string
  ftsToken: string
}): Promise<StubOpenAiServer> {
  const capturedUserTexts: string[] = []
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
        res.writeHead(404)
        res.end('Not found')
        return
      }
      let body: Record<string, unknown>
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>
      } catch {
        res.writeHead(400)
        res.end('Invalid JSON')
        return
      }
      const userText = collectUserText(body.messages)
      if (userText) capturedUserTexts.push(userText)

      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      })
      const baseChunk = { id: 'chatcmpl-e2e', object: 'chat.completion.chunk', model: 'stub-model' }

      if (!hasToolResult(body.messages, 'call_ts_1')) {
        emitToolCall(res, baseChunk, 'call_ts_1', 'tool_search', { query: 'artifact_publish' })
      } else if (!hasToolResult(body.messages, 'call_art_1')) {
        emitToolCall(res, baseChunk, 'call_art_1', 'artifact_publish', {
          title: options.artifactTitle,
          html: options.artifactHtml,
          initialState: { count: 1 },
        })
      } else {
        writeSseEvent(res, {
          ...baseChunk,
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', content: `Published widget ${options.ftsToken}.` },
              finish_reason: null,
            },
          ],
        })
        writeSseEvent(res, {
          ...baseChunk,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        })
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Stub server failed to bind')
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    capturedUserTexts,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      }),
  }
}
