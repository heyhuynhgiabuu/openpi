/**
 * browserMenu.ts — native context menu for the in-app Browser guest view.
 * "Add selection to chat" and "Inspect" reuse the same channels and guards as
 * the picker/DevTools: the selection travels on BROWSER_PICK_RESULT (untrusted
 * page data, ≤8 KB), and the menu never offers agent actions while an agent
 * controls the view.
 */
import { Menu } from 'electron'
import type { ContextMenuParams, MenuItemConstructorOptions, WebContents } from 'electron'
import type { BrowserPickResult } from '../../../src/lib/ipc'

const MAX_SELECTION = 8192

export interface BrowserMenuDeps {
  /** Push a pick-result payload to the owning renderer. */
  emit: (result: BrowserPickResult) => void
  pickStart: () => void
  copyImageAt: (x: number, y: number) => void
  openDevTools: () => void
  agentControlled: () => boolean
  /** Live page identity for the selection payload. */
  page: () => { url: string; title: string }
}

/** Pure template builder so tests can inspect items and fire clicks. */
export function browserMenuTemplate(
  params: Pick<
    ContextMenuParams,
    'selectionText' | 'pageURL' | 'mediaType' | 'hasImageContents' | 'x' | 'y'
  >,
  deps: BrowserMenuDeps
): MenuItemConstructorOptions[] {
  const blocked = deps.agentControlled()
  const items: MenuItemConstructorOptions[] = [
    {
      id: 'openpi-add-selection',
      label: 'Add selection to chat',
      enabled: !blocked && params.selectionText.length > 0,
      click: () => {
        const page = deps.page()
        deps.emit({
          type: 'selection',
          text: params.selectionText.slice(0, MAX_SELECTION),
          url: (params.pageURL || page.url).slice(0, 2048),
          title: page.title.slice(0, 512),
        })
      },
    },
    {
      id: 'openpi-pick-element',
      label: 'Pick element for chat…',
      enabled: !blocked,
      click: () => deps.pickStart(),
    },
  ]
  if (params.mediaType === 'image') {
    items.push({
      id: 'openpi-copy-image',
      label: 'Copy Image',
      enabled: !blocked && params.hasImageContents,
      click: () => deps.copyImageAt(params.x, params.y),
    })
  }
  items.push(
    { type: 'separator' },
    {
      id: 'openpi-inspect',
      label: 'Inspect',
      enabled: !blocked,
      click: () => deps.openDevTools(),
    }
  )
  return items
}

export function attachBrowserContextMenu(wc: WebContents, deps: BrowserMenuDeps): void {
  wc.on('context-menu', (_event, params) => {
    Menu.buildFromTemplate(browserMenuTemplate(params, deps)).popup()
  })
}
