import { describe, expect, it, vi } from 'vitest'
import type { ContextMenuParams } from 'electron'
import { browserMenuTemplate, type BrowserMenuDeps } from '../electron/services/browser/browserMenu'

function deps(overrides?: Partial<Omit<BrowserMenuDeps, 'emit'>>) {
  return {
    emit: vi.fn(),
    pickStart: vi.fn(),
    copyImageAt: vi.fn(),
    openDevTools: vi.fn(),
    agentControlled: () => false,
    page: () => ({ url: 'http://x.test/page', title: 'Page Title' }),
    ...overrides,
  }
}

const params = (
  selectionText: string,
  overrides?: Partial<
    Pick<ContextMenuParams, 'mediaType' | 'hasImageContents' | 'x' | 'y' | 'pageURL'>
  >
): Pick<
  ContextMenuParams,
  'selectionText' | 'pageURL' | 'mediaType' | 'hasImageContents' | 'x' | 'y'
> => ({
  selectionText,
  pageURL: 'http://x.test/page',
  mediaType: 'none',
  hasImageContents: false,
  x: 0,
  y: 0,
  ...overrides,
})

describe('browserMenuTemplate', () => {
  it('offers selection, pick, separator, and inspect', () => {
    const items = browserMenuTemplate(params('hello'), deps())
    expect(items.map((i) => i.id ?? i.type)).toEqual([
      'openpi-add-selection',
      'openpi-pick-element',
      'separator',
      'openpi-inspect',
    ])
  })

  it('add-selection is disabled without selection text; emits selection payload', () => {
    const d = deps()
    const empty = browserMenuTemplate(params(''), d)
    expect(empty[0]?.enabled).toBe(false)

    const items = browserMenuTemplate(params('select me'), d)
    expect(items[0]?.enabled).toBe(true)
    const click = items[0]?.click
    expect(click).toBeTypeOf('function')
    // SAFETY: the MenuItem/BrowserWindow/event args are unused by our click handlers.
    click?.({} as never, {} as never, {} as never)
    expect(d.emit).toHaveBeenCalledWith({
      type: 'selection',
      text: 'select me',
      url: 'http://x.test/page',
      title: 'Page Title',
    })
  })

  it('caps the selection payload at 8 KB', () => {
    const d = deps()
    const items = browserMenuTemplate(params('x'.repeat(9000)), d)
    // SAFETY: the MenuItem/BrowserWindow/event args are unused by our click handlers.
    items[0]?.click?.({} as never, {} as never, {} as never)
    const sent = d.emit.mock.calls[0]?.[0]
    expect(sent?.type).toBe('selection')
    if (sent?.type === 'selection') expect(sent.text).toHaveLength(8192)
  })

  it('disables everything while the agent controls', () => {
    const items = browserMenuTemplate(params('hello'), deps({ agentControlled: () => true }))
    expect(items[0]?.enabled).toBe(false)
    expect(items[1]?.enabled).toBe(false)
    expect(items[3]?.enabled).toBe(false)
  })

  it('pick and inspect route to their actions when enabled', () => {
    const d = deps()
    const items = browserMenuTemplate(params('hello'), d)
    // SAFETY: the MenuItem/BrowserWindow/event args are unused by our click handlers.
    items[1]?.click?.({} as never, {} as never, {} as never)
    // SAFETY: same unused click args for the Inspect item.
    items[3]?.click?.({} as never, {} as never, {} as never)
    expect(d.pickStart).toHaveBeenCalled()
    expect(d.openDevTools).toHaveBeenCalled()
  })

  it('offers Copy Image only on images and invokes copyImageAt(x, y)', () => {
    const d = deps()
    const items = browserMenuTemplate(
      params('', { mediaType: 'image', hasImageContents: true, x: 42, y: 84 }),
      d
    )
    const copyItem = items.find((i) => i.id === 'openpi-copy-image')
    expect(copyItem?.enabled).toBe(true)
    // SAFETY: unused MenuItem/BrowserWindow/event args.
    copyItem?.click?.({} as never, {} as never, {} as never)
    expect(d.copyImageAt).toHaveBeenCalledWith(42, 84)

    const emptyImg = browserMenuTemplate(
      params('', { mediaType: 'image', hasImageContents: false, x: 1, y: 2 }),
      d
    )
    expect(emptyImg.find((i) => i.id === 'openpi-copy-image')?.enabled).toBe(false)

    const agentBlocked = browserMenuTemplate(
      params('', { mediaType: 'image', hasImageContents: true, x: 1, y: 2 }),
      deps({ agentControlled: () => true })
    )
    expect(agentBlocked.find((i) => i.id === 'openpi-copy-image')?.enabled).toBe(false)
  })
})
