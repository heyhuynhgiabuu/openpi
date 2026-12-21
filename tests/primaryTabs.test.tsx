import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush, Show } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TopBar } from '../src/components/TopBar'
import { TopBarSessionTabs } from '../src/components/TopBarSessionTabs'
import { createComposerFocusController } from '../src/hooks/session/composerFocus'
import type { PrimarySessionTab, PrimarySurface } from '../src/hooks/usePrimaryTabs'

afterEach(() => cleanup())

function makeTab(
  path: string,
  title: string,
  status: PrimarySessionTab['status'] = 'idle'
): PrimarySessionTab {
  return { path, title, status, worktreeBranch: null }
}

describe('TopBarSessionTabs', () => {
  it('renders pinned Home first without a close button, uses navigation semantics, and wires +', () => {
    const onSelectHome = vi.fn()
    const onNewSession = vi.fn()
    const tabs = [makeTab('durable://1', 'First thread', 'running')]

    const { container, getByLabelText } = render(() => (
      <TopBarSessionTabs
        tabs={tabs}
        activeSurface={{ type: 'home' }}
        editing={false}
        draft=""
        onInputRef={() => undefined}
        onDraftChange={() => undefined}
        onCommitEdit={() => undefined}
        onCancelEdit={() => undefined}
        onStartEdit={() => undefined}
        onSelectHome={onSelectHome}
        onSelectSession={() => undefined}
        onCloseTab={() => undefined}
        onNewSession={onNewSession}
      />
    ))

    const nav = container.querySelector('nav.topbar-tabs-nav')
    expect(nav?.getAttribute('aria-label')).toBe('Open surfaces')
    expect(container.querySelector('[role="tablist"]')).toBeNull()
    expect(container.querySelector('[role="tab"]')).toBeNull()

    const allTabs = container.querySelectorAll('.topbar-tab')
    expect(allTabs).toHaveLength(2)
    expect(allTabs[0]?.classList.contains('topbar-tab--home')).toBe(true)
    expect(allTabs[0]?.querySelector('.topbar-tab-close')).toBeNull()
    expect(allTabs[0]?.querySelector('.topbar-tab-label')).toBeNull()
    expect(allTabs[0]?.querySelector('button')?.getAttribute('aria-label')).toBe('Home')
    expect(allTabs[0]?.querySelector('button')?.getAttribute('aria-current')).toBe('page')
    expect(allTabs[1]?.querySelector('button')?.getAttribute('aria-current')).toBeNull()

    // Session activity status renders on session tabs consistently with the sidebar.
    expect(allTabs[1]?.querySelector('.sidebar-activity-spinner')).toBeTruthy()
    expect(allTabs[1]?.querySelector('.topbar-tab-label')?.textContent).toBe('First thread')
    expect(getByLabelText('Close First thread')).toBeTruthy()

    fireEvent.click(getByLabelText('New session'))
    expect(onNewSession).toHaveBeenCalledTimes(1)
    expect(onSelectHome).not.toHaveBeenCalled()
  })

  it('preserves double-click rename on the active session tab and ignores inactive/Home tabs', () => {
    const onStartEdit = vi.fn()
    const onCommitEdit = vi.fn()
    const tabs = [makeTab('durable://1', 'Alpha'), makeTab('durable://2', 'Beta')]

    const view = render(() => (
      <TopBarSessionTabs
        tabs={tabs}
        activeSurface={{ type: 'session', path: 'durable://1' }}
        editing={false}
        draft="Alpha"
        onInputRef={() => undefined}
        onDraftChange={() => undefined}
        onCommitEdit={onCommitEdit}
        onCancelEdit={() => undefined}
        onStartEdit={onStartEdit}
        onSelectHome={() => undefined}
        onSelectSession={() => undefined}
        onCloseTab={() => undefined}
        onNewSession={() => undefined}
      />
    ))

    fireEvent.dblClick(view.getByLabelText('Home'))
    fireEvent.dblClick(view.getByText('Beta'))
    expect(onStartEdit).not.toHaveBeenCalled()

    fireEvent.dblClick(view.getByText('Alpha'))
    expect(onStartEdit).toHaveBeenCalledTimes(1)
    view.unmount()

    const editingView = render(() => (
      <TopBarSessionTabs
        tabs={tabs}
        activeSurface={{ type: 'session', path: 'durable://1' }}
        editing={true}
        draft="Renamed"
        onInputRef={() => undefined}
        onDraftChange={() => undefined}
        onCommitEdit={onCommitEdit}
        onCancelEdit={() => undefined}
        onStartEdit={onStartEdit}
        onSelectHome={() => undefined}
        onSelectSession={() => undefined}
        onCloseTab={() => undefined}
        onNewSession={() => undefined}
      />
    ))
    const input = editingView.getByLabelText('Rename session')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCommitEdit).toHaveBeenCalledTimes(1)
  })

  it('scrolls the newly selected tab into view when activeSurface changes', () => {
    const scrollIntoView = vi.fn()
    const original = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scrollIntoView

    try {
      const [activeSurface, setActiveSurface] = createSignal<PrimarySurface>({ type: 'home' })
      const tabs = [makeTab('durable://1', 'Alpha'), makeTab('durable://2', 'Beta')]

      render(() => (
        <TopBarSessionTabs
          tabs={tabs}
          activeSurface={activeSurface()}
          editing={false}
          draft=""
          onInputRef={() => undefined}
          onDraftChange={() => undefined}
          onCommitEdit={() => undefined}
          onCancelEdit={() => undefined}
          onStartEdit={() => undefined}
          onSelectHome={() => undefined}
          onSelectSession={() => undefined}
          onCloseTab={() => undefined}
          onNewSession={() => undefined}
        />
      ))
      flush()
      scrollIntoView.mockClear()

      setActiveSurface({ type: 'session', path: 'durable://2' })
      flush()
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
    } finally {
      HTMLElement.prototype.scrollIntoView = original
    }
  })

  it('focuses the composer immediately on tab switch from Home without dropping first typed characters', async () => {
    let textareaEl: HTMLTextAreaElement | undefined
    const composerFocus = createComposerFocusController(
      () => textareaEl,
      (el) => {
        textareaEl = el
      }
    )

    const [activeSurface, setActiveSurface] = createSignal<PrimarySurface>({ type: 'home' })
    const [typed, setTyped] = createSignal('')
    const tabs = [makeTab('durable://1', 'Alpha')]

    const { getByText } = render(() => (
      <div>
        <TopBarSessionTabs
          tabs={tabs}
          activeSurface={activeSurface()}
          editing={false}
          draft=""
          onInputRef={() => undefined}
          onDraftChange={() => undefined}
          onCommitEdit={() => undefined}
          onCancelEdit={() => undefined}
          onStartEdit={() => undefined}
          onSelectHome={() => setActiveSurface({ type: 'home' })}
          onSelectSession={(path) => {
            setActiveSurface({ type: 'session', path })
            composerFocus.focusComposer()
          }}
          onCloseTab={() => undefined}
          onNewSession={() => undefined}
        />
        <Show when={activeSurface().type === 'session'}>
          <textarea
            ref={composerFocus.setTextareaRef}
            aria-label="Composer"
            value={typed()}
            onInput={(e) => setTyped(e.currentTarget.value)}
          />
        </Show>
      </div>
    ))

    fireEvent.click(getByText('Alpha'))
    flush()
    await Promise.resolve()

    expect(document.activeElement).toBe(textareaEl)
    if (!textareaEl) throw new Error('expected composer textarea to mount')
    fireEvent.input(textareaEl, { target: { value: 'hello' } })
    flush()
    expect(typed()).toBe('hello')
  })

  it('keeps the rename input mounted and focused across concurrent tab status updates', () => {
    const [tabs, setTabs] = createSignal<PrimarySessionTab[]>([
      makeTab('durable://1', 'Alpha', 'idle'),
      makeTab('durable://2', 'Beta', 'idle'),
    ])
    const { getByLabelText } = render(() => (
      <TopBarSessionTabs
        tabs={tabs()}
        activeSurface={{ type: 'session', path: 'durable://1' }}
        editing={true}
        draft="Alpha"
        onInputRef={() => undefined}
        onDraftChange={() => undefined}
        onCommitEdit={() => undefined}
        onCancelEdit={() => undefined}
        onStartEdit={() => undefined}
        onSelectHome={() => undefined}
        onSelectSession={() => undefined}
        onCloseTab={() => undefined}
        onNewSession={() => undefined}
      />
    ))

    const inputBefore = getByLabelText('Rename session')
    inputBefore.focus()
    setTabs([makeTab('durable://1', 'Alpha', 'running'), makeTab('durable://2', 'Beta', 'error')])
    flush()

    expect(getByLabelText('Rename session')).toBe(inputBefore)
    expect(document.activeElement).toBe(inputBefore)
  })

  it('ignores startRename while Home is active so editing never leaks to the next tab', () => {
    let startRename: (() => void) | undefined
    const [surface, setSurface] = createSignal<PrimarySurface>({ type: 'home' })
    const tabs = [makeTab('durable://1', 'Alpha')]

    const { queryByLabelText } = render(() => (
      <TopBar
        sessionName="Alpha"
        onRenameSession={() => undefined}
        startRenameRef={(fn) => {
          startRename = fn
        }}
        sessionTabs={tabs}
        activeSurface={surface()}
        onSelectHome={() => setSurface({ type: 'home' })}
        onSelectSession={(path) => setSurface({ type: 'session', path })}
        onCloseTab={() => undefined}
        onNewSession={() => undefined}
      />
    ))

    startRename?.()
    flush()
    setSurface({ type: 'session', path: 'durable://1' })
    flush()
    expect(queryByLabelText('Rename session')).toBeNull()
  })
})

describe('createComposerFocusController', () => {
  it('skips composer auto-focus on coarse pointers and focuses on fine pointers', () => {
    let coarse = true
    vi.stubGlobal('matchMedia', () => ({ matches: coarse }))
    const ta = document.createElement('textarea')
    document.body.appendChild(ta)
    try {
      let ref: HTMLTextAreaElement | undefined
      const ctrl = createComposerFocusController(
        () => ref,
        (el) => {
          ref = el
        }
      )
      ctrl.setTextareaRef(ta)
      ctrl.focusComposer()
      expect(document.activeElement).not.toBe(ta)
      coarse = false
      ctrl.focusComposer()
      expect(document.activeElement).toBe(ta)
    } finally {
      ta.remove()
      vi.unstubAllGlobals()
    }
  })
})
