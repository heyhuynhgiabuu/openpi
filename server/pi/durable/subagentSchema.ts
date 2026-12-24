import type { Context } from '@earendil-works/chord/context'
import type { JsonValue } from '@earendil-works/chord/json'
import {
  AssistantEntry,
  type ConversationHandle,
  type SettledSubmissionRecord,
  type ToolExecutionApi,
} from '@earendil-works/pi-durable'
import { compile } from '@earendil-works/pi-schema'
import { messageText } from './text'

export const SUBAGENT_SCHEMA_MAX_BYTES = 16 * 1024
export const SUBAGENT_SCHEMA_MAX_DEPTH = 8
export const SUBAGENT_SCHEMA_MAX_OUTPUT_BYTES = 256 * 1024
const SUBAGENT_SCHEMA_MAX_NODES = 2048

const ALWAYS_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  '$ref',
  '$dynamicRef',
  '$recursiveRef',
  '__proto__',
  'constructor',
  'prototype',
])
const FORBIDDEN_KEYWORD_KEYS: ReadonlySet<string> = new Set([
  'pattern',
  'patternProperties',
  'uniqueItems',
])
const LITERAL_KEYWORD_KEYS: ReadonlySet<string> = new Set(['enum', 'const', 'default', 'examples'])

type SchemaInspectMode = 'schema' | 'properties' | 'literal'

export type CompiledSubagentSchema =
  | {
      readonly ok: true
      readonly json: string
      readonly validate: (
        value: unknown
      ) => { ok: true; value: JsonValue } | { ok: false; error: string }
    }
  | { readonly ok: false; readonly error: string }

function inspectSchemaNode(
  node: unknown,
  depth: number,
  seen: WeakSet<object>,
  counter: { nodes: number },
  mode: SchemaInspectMode = 'schema'
): string | null {
  counter.nodes += 1
  if (counter.nodes > SUBAGENT_SCHEMA_MAX_NODES) {
    return `Subagent schema exceeds max node count (${SUBAGENT_SCHEMA_MAX_NODES})`
  }
  if (depth > SUBAGENT_SCHEMA_MAX_DEPTH) {
    return `Subagent schema exceeds max nesting depth (${SUBAGENT_SCHEMA_MAX_DEPTH})`
  }
  if (node === null || typeof node !== 'object') return null
  if (seen.has(node)) return 'Subagent schema must not contain circular references'
  seen.add(node)
  try {
    if (Array.isArray(node)) {
      for (const item of node) {
        const err = inspectSchemaNode(item, depth + 1, seen, counter, mode)
        if (err) return err
      }
      return null
    }
    for (const key of Object.getOwnPropertyNames(node)) {
      if (
        ALWAYS_FORBIDDEN_KEYS.has(key) ||
        (mode === 'schema' && FORBIDDEN_KEYWORD_KEYS.has(key))
      ) {
        return `Subagent schema keyword "${key}" is not allowed`
      }
      let nextMode: SchemaInspectMode = 'schema'
      if (mode === 'literal') {
        nextMode = 'literal'
      } else if (mode === 'schema') {
        if (key === 'properties') nextMode = 'properties'
        else if (LITERAL_KEYWORD_KEYS.has(key)) nextMode = 'literal'
      }
      const child = (node as Record<string, unknown>)[key]
      const err = inspectSchemaNode(child, depth + 1, seen, counter, nextMode)
      if (err) return err
    }
    return null
  } finally {
    seen.delete(node)
  }
}

/**
 * Safely validates and compiles a caller-supplied JSON Schema for foreground subagent structured
 * output using `@earendil-works/pi-schema`. Rejects `$ref`/`$dynamicRef`/`$recursiveRef`,
 * `pattern`/`patternProperties`/`uniqueItems` keywords, prototype keys, circular refs, and
 * oversized/deep schemas.
 */
export function compileSubagentOutputSchema(schema: unknown): CompiledSubagentSchema {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { ok: false, error: 'Subagent schema must be a JSON Schema object' }
  }
  const nodeErr = inspectSchemaNode(schema, 0, new WeakSet<object>(), { nodes: 0 })
  if (nodeErr) return { ok: false, error: nodeErr }

  let json: string
  try {
    json = JSON.stringify(schema)
  } catch {
    return { ok: false, error: 'Subagent schema must be JSON-serializable' }
  }
  if (Buffer.byteLength(json, 'utf8') > SUBAGENT_SCHEMA_MAX_BYTES) {
    return { ok: false, error: `Subagent schema exceeds ${SUBAGENT_SCHEMA_MAX_BYTES} byte limit` }
  }

  try {
    const validator = compile(schema)
    return {
      ok: true,
      json,
      validate(value: unknown) {
        const result = validator.validate(value)
        if (result.ok) {
          // SAFETY: `value` came from `JSON.parse` so it is strictly JSON-serializable.
          return { ok: true, value: result.value as JsonValue }
        }
        const detail = result.errors
          .slice(0, 8)
          .map((e) => `${e.path || '$'}: ${e.message}`)
          .join('; ')
        return { ok: false, error: detail || 'Output did not match schema' }
      },
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return { ok: false, error: `Invalid subagent schema: ${msg}` }
  }
}

/** Extract JSON from raw text or a single fenced `json` code block. */
export function parseSubagentJsonText(
  text: string
): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = text.trim()
  if (!trimmed) return { ok: false, error: 'Subagent returned empty output' }
  if (Buffer.byteLength(trimmed, 'utf8') > SUBAGENT_SCHEMA_MAX_OUTPUT_BYTES) {
    return {
      ok: false,
      error: `Subagent output exceeds ${SUBAGENT_SCHEMA_MAX_OUTPUT_BYTES} byte limit`,
    }
  }
  try {
    return { ok: true, value: JSON.parse(trimmed) }
  } catch {
    // Fall through to single fenced block extraction.
  }
  const fenceMatches = [...trimmed.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)```/gi)]
  if (fenceMatches.length !== 1) {
    return { ok: false, error: 'Expected raw JSON or a single fenced ```json``` block' }
  }
  const inner = fenceMatches[0]?.[1]?.trim() ?? ''
  if (!inner) return { ok: false, error: 'Empty fenced JSON block' }
  try {
    return { ok: true, value: JSON.parse(inner) }
  } catch (error) {
    return {
      ok: false,
      error: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

export function appendSchemaInstruction(task: string, schemaJson: string): string {
  return `${task}\n\nRespond ONLY with valid JSON matching this JSON Schema (no extra prose):\n\`\`\`json\n${schemaJson}\n\`\`\``
}

export function buildSchemaRepairPrompt(validationError: string, schemaJson: string): string {
  return `Your previous reply did not validate against the required JSON Schema.\nErrors: ${validationError}\n\nReply ONLY with valid JSON matching:\n\`\`\`json\n${schemaJson}\n\`\`\``
}

export async function readSubagentAnswer(
  settled: SettledSubmissionRecord,
  api: ToolExecutionApi,
  context: Context
): Promise<string> {
  if (settled.status !== 'done' || (settled.type !== 'input' && settled.type !== 'continue')) {
    return ''
  }
  return api.commit(async (tx) => {
    const entry = await tx.entry(AssistantEntry, settled.answer)
    return messageText(entry?.model?.[0]) ?? ''
  }, context)
}

export async function validateAndRepairSubagentOutput(params: {
  compiledSchema: Extract<CompiledSubagentSchema, { ok: true }>
  settled: SettledSubmissionRecord
  child: ConversationHandle
  api: ToolExecutionApi
  context: Context
}): Promise<{
  settled: SettledSubmissionRecord
  answer: string
  data?: JsonValue
  schemaError?: string
}> {
  let settled = params.settled
  let answer = await readSubagentAnswer(settled, params.api, params.context)
  if (settled.status !== 'done') return { settled, answer }
  const check = (text: string): { ok: true; value: JsonValue } | { ok: false; error: string } => {
    const parsed = parseSubagentJsonText(text)
    return parsed.ok ? params.compiledSchema.validate(parsed.value) : parsed
  }
  let validated = check(answer)
  if (!validated.ok) {
    settled = await (
      await params.child.submit(
        {
          type: 'input',
          content: buildSchemaRepairPrompt(validated.error, params.compiledSchema.json),
          requestId: `subagent:${params.api.taskId}:schema-repair`,
        },
        params.context
      )
    ).wait(params.context)
    answer = await readSubagentAnswer(settled, params.api, params.context)
    if (settled.status === 'done') validated = check(answer)
  }
  if (settled.status === 'done' && validated.ok) return { settled, answer, data: validated.value }
  if (settled.status === 'done' && !validated.ok) {
    return { settled, answer, schemaError: validated.error }
  }
  return { settled, answer }
}
