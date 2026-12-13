import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'

import { createBrowserToolsExtension } from '../electron/pi/durable/browserTools'
import { createCdpSessionManager } from '../electron/services/browser/cdpSession'
import { createBrowserAgentBridge } from '../electron/services/browser/browserAgentBridge'
import type { BrowserViewController } from '../electron/services/browser/browserView'
import type { PickerWebContentsLike } from '../electron/services/browser/elementPicker'
import type { ReviewAsk } from '../electron/pi/durable/reviewAsk'

type Listener = (...args: unknown[]) => void

export const AX_TREE = {
  nodes: [
    {
      nodeId: '1',
      backendDOMNodeId: 100,
      role: { value: 'RootWebArea' },
      name: { value: 'Demo Page' },
    },
    {
      nodeId: '2',
      backendDOMNodeId: 101,
      role: { value: 'heading' },
      name: { value: 'QA Heading' },
    },
    {
      nodeId: '3',
      backendDOMNodeId: 102,
      role: { value: 'textbox' },
      name: { value: 'Input field' },
    },
    { nodeId: '4', backendDOMNodeId: 103, role: { value: 'button' }, name: { value: 'Go' } },
    { nodeId: '5', ignored: true, role: { value: 'generic' }, name: { value: 'hidden' } },
    { nodeId: '6', role: { value: 'generic' } },
  ],
}

export function makeWorld(options: { attachThrows?: boolean } = {}) {
  const commands: Array<{ method: string; params?: Record<string, unknown> }> = []
  let axTree: unknown = AX_TREE
  const dbgListeners = new Map<string, Set<Listener>>()
  const wcListeners = new Map<string, Set<Listener>>()
  const bind = (map: Map<string, Set<Listener>>) => (event: string, listener: Listener) => {
    let set = map.get(event)
    if (!set) map.set(event, (set = new Set()))
    set.add(listener)
  }
  const unbind = (map: Map<string, Set<Listener>>) => (event: string, listener: Listener) => {
    map.get(event)?.delete(listener)
  }
  const debug = {
    attached: false,
    attach() {
      if (options.attachThrows) throw new Error('already attached')
      this.attached = true
    },
    detach() {
      this.attached = false
    },
    isAttached() {
      return this.attached
    },
    async sendCommand(method: string, params?: Record<string, unknown>) {
      commands.push({ method, params })
      if (method === 'Accessibility.getFullAXTree') return axTree
      if (method === 'DOM.getBoxModel') {
        // Strict: only the fixture's real backend ids have a box.
        const id = params?.backendNodeId
        if (typeof id !== 'number' || id < 100 || id > 103) return {}
        return { model: { border: [10, 20, 60, 20, 60, 45, 10, 45] } }
      }
      if (method === 'Page.captureScreenshot') return { data: 'iVBORw0KGgoAAAANSUhEUg==' }
      return {}
    },
    on: bind(dbgListeners),
    removeListener: unbind(dbgListeners),
  }
  const contents = {
    debugger: debug,
    destroyed: false,
    getURL: () => 'http://127.0.0.1:8080/qa',
    getTitle: () => 'QA Page',
    isDestroyed() {
      return this.destroyed
    },
    on: bind(wcListeners),
    removeListener: unbind(wcListeners),
  }
  // SAFETY: fake covers the debugger/contents seam used by the manager.
  const typed = contents as unknown as PickerWebContentsLike
  const emitDbg = (event: string, ...args: unknown[]) =>
    [...(dbgListeners.get(event) ?? [])].forEach((l) => l(null, ...args))
  const emitWc = (event: string, ...args: unknown[]) =>
    [...(wcListeners.get(event) ?? [])].forEach((l) => l(...args))
  const setAxTree = (tree: unknown) => {
    axTree = tree
  }
  return { contents: typed, debug, commands, emitDbg, emitWc, setAxTree }
}

function makeApi(conversationId = 7) {
  // SAFETY: tools only read conversationId/callId from the api. pi-durable's
  // ToolExecutionApi stays unimported to satisfy the confinement gate.
  return { conversationId, callId: 'call-1' } as never
}

export function makeDeps(opts: {
  world?: ReturnType<typeof makeWorld>
  navigate?: (url: string) => { type: string; reason?: string }
  /** Replace the default did-finish-load emission after an ok navigate. */
  loadEvents?: () => void
  ask?: ReviewAsk
  isRemote?: boolean
}) {
  const world = opts.world ?? makeWorld()
  const cdp = createCdpSessionManager({ contents: () => world.contents })
  const emitted: unknown[] = []
  // SAFETY: only cdp()/navigate() are used by the tools path.
  const controller = {
    cdp: () => cdp,
    // Navigation completes on the next microtask — the tool awaits did-finish-load.
    navigate: (url: string) => {
      const verdict = (opts.navigate ?? (() => ({ type: 'ok' })))(url)
      if (verdict.type === 'ok')
        queueMicrotask(() =>
          opts.loadEvents ? opts.loadEvents() : world.emitWc('did-finish-load')
        )
      return verdict
    },
    webContents: () => world.contents,
  } as unknown as BrowserViewController
  const bridge = createBrowserAgentBridge({
    getController: () => controller,
    emit: (s) => emitted.push(s),
  })
  const ask = opts.ask ?? (async () => ({ id: 'x', value: 'Deny' }))
  const settleWatches = new Map<number, () => void>()
  const extension = createBrowserToolsExtension({
    getBridge: () => bridge,
    ask,
    isRemoteConversation: async () => opts.isRemote ?? false,
    watchRunSettled: async (conversationId, onSettled) => {
      settleWatches.set(conversationId, onSettled)
      return async () => {
        settleWatches.delete(conversationId)
      }
    },
    isMacPlatform: false,
  })
  const tools = new Map((extension.tools ?? []).map((t) => [t.name, t]))
  const exec = (
    name: string,
    args: Record<string, unknown>,
    convId = 7,
    ctx = BACKGROUND_CONTEXT
  ) => tools.get(name)?.execute(args as never, makeApi(convId), ctx)
  return { world, cdp, bridge, emitted, exec, tools, settleWatches }
}
