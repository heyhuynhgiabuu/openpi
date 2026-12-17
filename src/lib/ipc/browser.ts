import { z } from 'zod'
import { MAX_PROMPT_IMAGE_BASE64_LENGTH } from './session'

export const browserNavigateRequestSchema = z.object({
  url: z.string().min(1).max(2048),
})
export type BrowserNavigateRequest = z.infer<typeof browserNavigateRequestSchema>

export const browserNavigateResultSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ok') }),
  z.object({ type: z.literal('blocked'), reason: z.string().min(1) }),
])
export type BrowserNavigateResult = z.infer<typeof browserNavigateResultSchema>

export const browserHistoryRequestSchema = z.object({
  action: z.enum(['back', 'forward', 'reload', 'stop']),
})
export type BrowserHistoryRequest = z.infer<typeof browserHistoryRequestSchema>

const browserBoundSchema = z.number().int().min(0).max(16384)
export const browserSetBoundsSchema = z.object({
  x: browserBoundSchema,
  y: browserBoundSchema,
  width: browserBoundSchema,
  height: browserBoundSchema,
  visible: z.boolean(),
})
export type BrowserSetBounds = z.infer<typeof browserSetBoundsSchema>

export const browserSetDeviceSchema = z.object({
  preset: z.enum(['responsive', 'mobile', 'tablet', 'desktop']),
})
export type BrowserSetDevice = z.infer<typeof browserSetDeviceSchema>
export type BrowserDevicePreset = BrowserSetDevice['preset']

export const browserSetMutedSchema = z.object({
  muted: z.boolean(),
})
export type BrowserSetMuted = z.infer<typeof browserSetMutedSchema>

export const browserConsoleEntrySchema = z.object({
  level: z.enum(['error', 'warning']),
  text: z.string().max(500),
  location: z.string().max(512),
})
export type BrowserConsoleEntry = z.infer<typeof browserConsoleEntrySchema>

export const browserConsoleErrorsResultSchema = z.object({
  entries: z.array(browserConsoleEntrySchema).max(20),
})
export type BrowserConsoleErrorsResult = z.infer<typeof browserConsoleErrorsResultSchema>

export const browserStateSchema = z.object({
  url: z.string(),
  title: z.string(),
  loading: z.boolean(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  consoleErrorCount: z.number().int().min(0),
  muted: z.boolean().optional(),
})
export type BrowserState = z.infer<typeof browserStateSchema>

export const browserShortcutKeySchema = z.enum([
  'command-palette',
  'close-tab',
  'focus-url',
  'reload-page',
])
export const browserShortcutSchema = z.object({
  key: browserShortcutKeySchema,
})
export type BrowserShortcut = z.infer<typeof browserShortcutSchema>

/** Same ok/blocked shape as navigation; the picker reuses the verdict contract. */
export type BrowserPickStartResult = BrowserNavigateResult
export const browserPickStartResultSchema = browserNavigateResultSchema

const pickedElementRectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
})
export const pickedBrowserElementSchema = z.object({
  url: z.string().max(2048),
  title: z.string().max(512),
  selector: z.string().max(512),
  tag: z.string().min(1).max(64),
  html: z.string().max(8300),
  rect: pickedElementRectSchema.optional(),
})
export type PickedBrowserElement = z.infer<typeof pickedBrowserElementSchema>

export const browserPickResultSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('picked'), element: pickedBrowserElementSchema }),
  z.object({ type: z.literal('cancelled') }),
  z.object({
    type: z.literal('selection'),
    text: z.string().max(8192),
    url: z.string().max(2048),
    title: z.string().max(512),
  }),
])
export type BrowserPickResult = z.infer<typeof browserPickResultSchema>

/** Picker lifecycle pushed to the renderer regardless of who started the pick. */
export const browserPickStateSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('picking') }),
  z.object({ type: z.literal('idle') }),
  z.object({ type: z.literal('blocked'), reason: z.string().min(1) }),
])
export type BrowserPickState = z.infer<typeof browserPickStateSchema>

/** Whether an agent conversation currently controls the guest browser view. */
export const browserAgentStateSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('idle') }),
  z.object({ type: z.literal('controlling'), conversationId: z.number() }),
])
export type BrowserAgentState = z.infer<typeof browserAgentStateSchema>

export const browserCaptureResultSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ok'),
    data: z.string().min(1).max(MAX_PROMPT_IMAGE_BASE64_LENGTH),
    mimeType: z.literal('image/png'),
    name: z.string().min(1).max(120),
  }),
  z.object({ type: z.literal('blocked'), reason: z.string().min(1) }),
])
export type BrowserCaptureResult = z.infer<typeof browserCaptureResultSchema>
