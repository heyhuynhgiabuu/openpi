import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { z } from 'zod'

const messageSchema = z.object({ role: z.string(), content: z.unknown().optional() }).passthrough()

const chatRequestSchema = z
  .object({ model: z.string().optional(), messages: z.array(messageSchema) })
  .passthrough()

export interface RecordedRemotePwaRequest {
  model: string
  lastUserText: string
  toolResultCount: number
  toolResultContentsAfterLastUser: string[]
}

export interface RemotePwaStubHandle {
  baseUrl: string
  requests: RecordedRemotePwaRequest[]
  close: () => Promise<void>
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

function sseChunk(id: string, created: number, model: string, choices: unknown[], usage?: unknown) {
  const payload = usage
    ? { id, object: 'chat.completion.chunk', created, model, choices, usage }
    : { id, object: 'chat.completion.chunk', created, model, choices }
  return `data: ${JSON.stringify(payload)}\n\n`
}

function writeTextStream(res: http.ServerResponse, id: string, model: string, text: string): void {
  const created = Math.floor(Date.now() / 1000)
  res.write(
    sseChunk(id, created, model, [
      { index: 0, delta: { role: 'assistant', content: text }, finish_reason: null },
    ])
  )
  res.write(
    sseChunk(id, created, model, [{ index: 0, delta: {}, finish_reason: 'stop' }], {
      prompt_tokens: 40,
      completion_tokens: 12,
      total_tokens: 52,
    })
  )
  res.write('data: [DONE]\n\n')
  res.end()
}

function writeAskQuestionStream(res: http.ServerResponse, id: string, model: string): void {
  const created = Math.floor(Date.now() / 1000)
  const argsJson = JSON.stringify({
    questions: [
      {
        question: 'Choose remote target?',
        options: ['(Recommended) Fast lane', 'Safe lane'],
      },
    ],
  })
  res.write(
    sseChunk(id, created, model, [
      {
        index: 0,
        delta: {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              index: 0,
              id: 'call_pwa_ask_1',
              type: 'function',
              function: { name: 'ask_question', arguments: argsJson },
            },
          ],
        },
        finish_reason: null,
      },
    ])
  )
  res.write(
    sseChunk(id, created, model, [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], {
      prompt_tokens: 40,
      completion_tokens: 18,
      total_tokens: 58,
    })
  )
  res.write('data: [DONE]\n\n')
  res.end()
}

export async function startRemotePwaOpenAiStub(): Promise<RemotePwaStubHandle> {
  const requests: RecordedRemotePwaRequest[] = []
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
      let model = 'stub-remote'
      let lastUserText = ''
      let toolResultContentsAfterLastUser: string[] = []
      const parsed = chatRequestSchema.safeParse(rawJson)
      if (parsed.success) {
        model = parsed.data.model ?? 'stub-remote'
        let lastUserIdx = -1
        for (let i = 0; i < parsed.data.messages.length; i += 1) {
          const message = parsed.data.messages[i]
          if (message?.role === 'user') {
            lastUserIdx = i
            lastUserText = extractText(message.content)
          }
        }
        toolResultContentsAfterLastUser = parsed.data.messages
          .slice(lastUserIdx + 1)
          .filter((message) => message.role === 'tool')
          .map((message) => extractText(message.content))
      }
      const toolResultCount = toolResultContentsAfterLastUser.length
      requests.push({ model, lastUserText, toolResultCount, toolResultContentsAfterLastUser })

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })
      const id = `chatcmpl-pwa-e2e-${requests.length}`
      if (lastUserText.includes('ASK_FROM_PWA') && toolResultCount === 0) {
        writeAskQuestionStream(res, id, model)
        return
      }
      if (lastUserText.includes('ASK_FROM_PWA')) {
        writeTextStream(res, id, model, 'PWA_ASK_VERIFIED')
        return
      }
      if (lastUserText.includes('REMOTE_PROMPT_PING')) {
        writeTextStream(res, id, model, 'PWA_CONTROL_VERIFIED')
        return
      }
      writeTextStream(res, id, model, 'PWA_IDLE_REPLY')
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

export function seedRemotePwaAgentConfig(agentDir: string, baseUrl: string): void {
  fs.mkdirSync(agentDir, { recursive: true })
  fs.writeFileSync(
    path.join(agentDir, 'models.json'),
    JSON.stringify(
      {
        providers: {
          'e2e-stub': {
            name: 'E2E Stub',
            baseUrl,
            api: 'openai-completions',
            apiKey: '$OPENPI_E2E_STUB_KEY',
            models: [
              {
                id: 'stub-remote',
                name: 'Stub Remote',
                reasoning: false,
                contextWindow: 128000,
                maxTokens: 4096,
              },
            ],
          },
        },
      },
      null,
      2
    )
  )
  fs.writeFileSync(
    path.join(agentDir, 'settings.json'),
    JSON.stringify({ defaultProvider: 'e2e-stub', defaultModel: 'stub-remote' }, null, 2)
  )
}

export function buildCleanE2eEnv(extra: Record<string, string>): Record<string, string> {
  const {
    PI_CODING_AGENT_DIR: _a,
    OPENPI_AGENT_DIR: _b,
    ANTHROPIC_API_KEY: _c,
    OPENAI_API_KEY: _d,
    GEMINI_API_KEY: _e,
    HIVE_API_KEY: _f,
    ...inheritedEnv
  } = process.env
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(inheritedEnv)) {
    if (value !== undefined) env[key] = value
  }
  return { ...env, ...extra }
}

export function attachRuntimeTripwire(
  page: Page,
  label: string,
  opts?: { allowHttpStatus?: readonly number[] }
) {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  let allowStreamDrop = false
  const allowedPattern =
    opts?.allowHttpStatus && opts.allowHttpStatus.length > 0
      ? new RegExp(
          `^Failed to load resource: the server responded with a status of (${opts.allowHttpStatus.join('|')})\\b`
        )
      : null
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    if (allowedPattern?.test(text)) return
    if (
      allowStreamDrop &&
      text === 'Failed to load resource: net::ERR_INCOMPLETE_CHUNKED_ENCODING'
    ) {
      return
    }
    consoleErrors.push(text)
  })
  const check = async () => {
    if (pageErrors.length > 0 || consoleErrors.length > 0) {
      await test.info().attach(`runtime-errors-${label}.json`, {
        body: JSON.stringify({ pageErrors, consoleErrors }, null, 2),
        contentType: 'application/json',
      })
    }
    expect(pageErrors, `Uncaught page errors (${label})`).toEqual([])
    expect(consoleErrors, `Unexpected console.error messages (${label})`).toEqual([])
  }
  return Object.assign(check, {
    allowExpectedStreamDrop: () => {
      allowStreamDrop = true
    },
  })
}

export function initGitReviewWorkspace(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-git-rev-ws-')))
  fs.writeFileSync(path.join(dir, 'alpha.ts'), 'export const alpha = 1\n')
  fs.writeFileSync(path.join(dir, 'beta.ts'), 'export const beta = 1\n')
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'e2e@openpi.test'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'OpenPi E2E'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['add', 'alpha.ts', 'beta.ts'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'chore: seed review fixture'], { cwd: dir, stdio: 'ignore' })
  fs.writeFileSync(path.join(dir, 'alpha.ts'), 'export const alpha = 2\n')
  fs.writeFileSync(path.join(dir, 'beta.ts'), 'export const beta = 2\n')
  return dir
}
