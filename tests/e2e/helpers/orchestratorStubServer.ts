import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { z } from 'zod'

const chatRequestSchema = z
  .object({
    model: z.string().optional(),
    messages: z.array(
      z.object({ role: z.string(), content: z.unknown().optional() }).passthrough()
    ),
  })
  .passthrough()

export interface RecordedOrchestratorRequest {
  model: string
  hasToolResult: boolean
  toolResultCount: number
  rawBody: string
}

export interface OrchestratorStubAskQuestion {
  question: string
  options: readonly string[]
  is_multi_select?: boolean
}

export interface OrchestratorStubHandle {
  baseUrl: string
  requests: RecordedOrchestratorRequest[]
  close: () => Promise<void>
}

function sseChunk(payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify(payload)}\n\n`
}

function writeToolCallStream(
  res: http.ServerResponse,
  id: string,
  created: number,
  model: string,
  callId: string,
  toolName: string,
  argsJson: string
): void {
  res.write(
    sseChunk({
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                index: 0,
                id: callId,
                type: 'function',
                function: { name: toolName, arguments: argsJson },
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
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 45, completion_tokens: 18, total_tokens: 63 },
    })
  )
  res.write('data: [DONE]\n\n')
  res.end()
}

/**
 * Ephemeral `127.0.0.1` OpenAI Chat Completions SSE server for deterministic Orchestrator E2E.
 * With `askQuestion`: Planner #1 calls `ask_question`, Planner #2 calls `exit_plan_mode`,
 * and Executor #3 streams `completionHalves`. Without `askQuestion`: Planner #1 calls
 * `exit_plan_mode` and Executor #2 streams `completionHalves`.
 */
export async function startOrchestratorStubServer(options: {
  planText: string
  completionHalves: readonly [string, string]
  askQuestion?: OrchestratorStubAskQuestion
}): Promise<OrchestratorStubHandle> {
  const requests: RecordedOrchestratorRequest[] = []
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(404).end('not found')
      return
    }
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8')
      let model = ''
      let toolResultCount = 0
      try {
        const parsed = chatRequestSchema.safeParse(JSON.parse(rawBody))
        if (parsed.success) {
          model = parsed.data.model ?? ''
          toolResultCount = parsed.data.messages.filter((m) => m.role === 'tool').length
        }
      } catch {
        toolResultCount = 0
      }
      const hasToolResult = toolResultCount > 0
      requests.push({ model, hasToolResult, toolResultCount, rawBody })

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })
      const id = `chatcmpl-orch-e2e-${requests.length}`
      const created = Math.floor(Date.now() / 1000)

      if (options.askQuestion && toolResultCount === 0) {
        writeToolCallStream(
          res,
          id,
          created,
          model || 'stub-planner',
          'call_e2e_ask_1',
          'ask_question',
          JSON.stringify({ questions: [options.askQuestion] })
        )
        return
      }

      const planStepThreshold = options.askQuestion ? 1 : 0
      if (toolResultCount === planStepThreshold) {
        writeToolCallStream(
          res,
          id,
          created,
          model || 'stub-planner',
          'call_e2e_exit_plan_1',
          'exit_plan_mode',
          JSON.stringify({ plan: options.planText })
        )
        return
      }

      const [partA, partB] = options.completionHalves
      res.write(
        sseChunk({
          id,
          object: 'chat.completion.chunk',
          created,
          model: model || 'stub-executor',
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
          model: model || 'stub-executor',
          choices: [{ index: 0, delta: { content: partB }, finish_reason: null }],
        })
      )
      res.write(
        sseChunk({
          id,
          object: 'chat.completion.chunk',
          created,
          model: model || 'stub-executor',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 70, completion_tokens: 14, total_tokens: 84 },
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
