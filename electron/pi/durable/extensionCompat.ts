import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { tokenizeSource } from './extensionLexer'

/**
 * Phase 8.2d / #91: extension compatibility classifier for the durable runtime.
 *
 * Pi extensions are TS modules against `ExtensionAPI` (tools, commands, shortcuts, providers,
 * session events, message injection). The durable runtime has no extension host (`noExtensions:
 * true` in `durable/customizations.ts`; `durable/registry.ts` installs only customizations,
 * `openpi.policy`, and `openpi.review`). The only third-party extension API that runs on durable
 * today is `registerProvider` from user-global extensions (`durable/providers.ts`); project-local
 * extensions are excluded there because `getModelRuntime()` is process-wide.
 *
 * The analysis tokenizes the file instead of matching raw text, so comments, strings, and regex
 * literals never count as calls, without pulling `typescript` into the Electron main bundle.
 */

/** Every `ExtensionAPI` member this gate understands. */
export const extensionApis = [
  'registerTool',
  'registerCommand',
  'registerShortcut',
  'registerProvider',
  'sendMessage',
  'appendEntry',
  'setActiveTools',
  'tool_call',
  'context',
  'resources_discover',
  'session_events',
  'unknown_events',
] as const

export type ExtensionApi = (typeof extensionApis)[number]

/**
 * Actual support on the shipped durable runtime (for non-project extensions).
 *
 * Only `registerProvider` is drained (`durable/providers.ts`). Every other API — including
 * `registerTool` and `tool_call` — has no host on durable and silently does nothing unless
 * surfaced here.
 */
const API_SUPPORT: Record<ExtensionApi, 'supported' | 'unsupported'> = {
  registerProvider: 'supported',
  registerTool: 'unsupported',
  tool_call: 'unsupported',
  context: 'unsupported',
  resources_discover: 'unsupported',
  registerCommand: 'unsupported',
  registerShortcut: 'unsupported',
  sendMessage: 'unsupported',
  appendEntry: 'unsupported',
  setActiveTools: 'unsupported',
  session_events: 'unsupported',
  // An event this gate does not classify could do anything: never call it compatible.
  unknown_events: 'unsupported',
}

/** Method calls that map onto a durable concept. */
const METHOD_API: Readonly<Record<string, ExtensionApi>> = {
  registerTool: 'registerTool',
  registerCommand: 'registerCommand',
  registerShortcut: 'registerShortcut',
  registerProvider: 'registerProvider',
  sendMessage: 'sendMessage',
  appendEntry: 'appendEntry',
  setActiveTools: 'setActiveTools',
}

/** `on('<event>')` names mapped onto a category; anything else is `unknown_events`. */
const EVENT_API: Readonly<Record<string, ExtensionApi>> = {
  tool_call: 'tool_call',
  context: 'context',
  context_with_system: 'context',
  before_provider_request: 'context',
  resources_discover: 'resources_discover',
}

export const extensionCompatSchema = z.object({
  path: z.string(),
  /** APIs found in the source. */
  apis: z.array(z.enum(extensionApis)),
  /** Overall verdict for running this extension on the durable runtime. */
  verdict: z.enum(['compatible', 'partial', 'unsupported']),
  /** APIs with no durable host; empty only when every detected API runs on durable. */
  blocking: z.array(z.enum(extensionApis)),
  /** Hook names the gate could not classify, for reporting rather than guessing. */
  unknownEvents: z.array(z.string()),
})

export type ExtensionCompat = z.infer<typeof extensionCompatSchema>

export type ExtensionScope = 'user' | 'project' | 'temporary'

export interface DurableExtensionDescription {
  status: 'active' | 'partial' | 'inactive'
  warning?: string
}

/**
 * Detect the APIs used anywhere in the module, without trying to model JavaScript scoping.
 *
 * This is a compatibility *gate*, so it must fail safe: a false "unsupported" costs a review,
 * while a false "compatible" silently loses behaviour on the durable runtime. Any
 * `x.registerCommand(...)` or `x.on('<event>')` counts, whatever `x` is bound to.
 */
export function analyseSource(source: string): { apis: ExtensionApi[]; unknownEvents: string[] } {
  const tokens = tokenizeSource(source)
  const found = new Set<ExtensionApi>()
  const unknownEvents = new Set<string>()

  for (let i = 0; i + 2 < tokens.length; i += 1) {
    const dot = tokens[i]
    const name = tokens[i + 1]
    const open = tokens[i + 2]
    if (dot?.kind !== 'punct' || (dot.value !== '.' && dot.value !== '?.')) continue
    if (name?.kind !== 'ident') continue
    if (open?.kind !== 'punct' || open.value !== '(') continue

    const mapped = METHOD_API[name.value]
    if (mapped) found.add(mapped)

    if (name.value === 'on') {
      const firstArg = tokens[i + 3]
      const afterArg = tokens[i + 4]
      const isPlainLiteralArg =
        firstArg?.kind === 'string' &&
        afterArg?.kind === 'punct' &&
        (afterArg.value === ',' || afterArg.value === ')')
      if (isPlainLiteralArg) {
        const category = EVENT_API[firstArg.value]
        if (category) found.add(category)
        else {
          found.add('unknown_events')
          unknownEvents.add(firstArg.value)
        }
      } else {
        // A computed event name cannot be classified.
        found.add('unknown_events')
      }
    }
  }

  return { apis: extensionApis.filter((api) => found.has(api)), unknownEvents: [...unknownEvents] }
}

/** Classify one extension file against what the durable runtime actually executes. */
export function classifyExtension(
  filePath: string,
  options?: { scope?: ExtensionScope }
): ExtensionCompat {
  let source: string
  try {
    source = readFileSync(filePath, 'utf-8')
  } catch {
    return { path: filePath, apis: [], verdict: 'unsupported', blocking: [], unknownEvents: [] }
  }
  const { apis, unknownEvents } = analyseSource(source)
  if (options?.scope === 'project') {
    return { path: filePath, apis, verdict: 'unsupported', blocking: [...apis], unknownEvents }
  }
  const blocking = apis.filter((api) => API_SUPPORT[api] === 'unsupported')
  const hasProvider = apis.includes('registerProvider')
  const verdict: ExtensionCompat['verdict'] =
    hasProvider && blocking.length === 0
      ? 'compatible'
      : hasProvider && blocking.length > 0
        ? 'partial'
        : 'unsupported'
  return { path: filePath, apis, verdict, blocking, unknownEvents }
}

function formatInactiveApis(compat: ExtensionCompat): string {
  const labels: string[] = []
  for (const api of compat.blocking) {
    if (api === 'unknown_events') {
      if (compat.unknownEvents.length > 0) labels.push(...compat.unknownEvents)
      else labels.push('event hooks')
    } else {
      labels.push(api)
    }
  }
  return labels.join(', ')
}

/** Honest per-extension status and warning copy for the durable runtime. */
export function describeDurableExtension(
  compat: ExtensionCompat,
  scope: ExtensionScope
): DurableExtensionDescription {
  if (scope === 'project') {
    return {
      status: 'inactive',
      warning:
        'Inactive on the durable runtime: project-local extensions are not loaded on durable.',
    }
  }
  if (compat.verdict === 'compatible') {
    return { status: 'active' }
  }
  const inactiveList = formatInactiveApis(compat)
  const hasToolCall = compat.blocking.includes('tool_call')
  const reviewNote = hasToolCall
    ? " OpenPi's built-in pre-apply review gate is separate and unaffected."
    : ''

  if (compat.verdict === 'partial') {
    return {
      status: 'partial',
      warning: `Partially active on the durable runtime: model providers register, but ${inactiveList} do not run because durable has no extension host.${reviewNote}`,
    }
  }
  const detail = inactiveList
    ? `this extension's ${inactiveList} hooks/APIs do not run`
    : 'this extension does not run'
  return {
    status: 'inactive',
    warning: `Inactive on the durable runtime: durable has no extension host, so ${detail}.${reviewNote}`,
  }
}
