// @vitest-environment jsdom
import { render } from '@solidjs/web'
import { afterEach, describe, expect, it } from 'vitest'

import { conversationViewToMessages } from '../src/lib/conversationViewAdapter'
import { parseViewContent } from '../src/lib/conversationViewLive'
import type { OpenPiConversationView, SessionHistoryMessage } from '../src/lib/ipc'
import { UserMessage } from '../src/components/conversation/UserMessage'

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function makeView(entries: OpenPiConversationView['entries']): OpenPiConversationView {
  return {
    conversationId: 7,
    sessionId: 'durable-7',
    sessionName: 'Test',
    cwd: '/tmp/project',
    status: 'idle',
    model: null,
    thinkingLevel: 'medium',
    entries,
    hasMoreBefore: false,
    beforeEntryId: null,
    live: { tools: [], nestedTools: [], compactions: [] },
    queue: { steering: [], followUp: [] },
    subagents: [],
  }
}

describe('parseViewContent images', () => {
  it('collects raster image parts and drops svg/html mime types', () => {
    const parsed = parseViewContent([
      { type: 'text', text: 'look' },
      { type: 'image', data: PNG, mimeType: 'image/png' },
      { type: 'image', data: 'PHN2Zy8+', mimeType: 'image/svg+xml' },
      { type: 'image', data: 'PGh0bWw+', mimeType: 'text/html' },
      { type: 'image', data: '', mimeType: 'image/png' },
    ])
    expect(parsed.text).toBe('look')
    expect(parsed.images).toEqual([{ data: PNG, mimeType: 'image/png' }])
  })

  it('string content yields no images', () => {
    expect(parseViewContent('plain').images).toEqual([])
  })
})

describe('conversationViewToMessages user images', () => {
  it('attaches images to user messages and omits the field when empty', () => {
    const view = makeView([
      { id: 1, kind: 'user', role: 'user', timestamp: 1, content: 'plain text' },
      {
        id: 2,
        kind: 'user',
        role: 'user',
        timestamp: 2,
        content: [
          { type: 'text', text: '' },
          { type: 'image', data: PNG, mimeType: 'image/png' },
        ],
      },
    ])
    const messages = conversationViewToMessages(view)
    expect(messages[0]).toMatchObject({ role: 'user', text: 'plain text' })
    expect((messages[0] as SessionHistoryMessage).images).toBeUndefined()
    expect((messages[1] as SessionHistoryMessage).images).toEqual([
      { data: PNG, mimeType: 'image/png' },
    ])
  })
})

describe('UserMessage image rendering', () => {
  const containers: HTMLElement[] = []
  afterEach(() => containers.splice(0).forEach((el) => el.remove()))

  function renderMessage(overrides: Partial<SessionHistoryMessage>) {
    const container = document.createElement('div')
    containers.push(container)
    document.body.append(container)
    const message: SessionHistoryMessage = {
      id: '1',
      role: 'user',
      text: '',
      toolCards: [],
      ...overrides,
    }
    render(() => <UserMessage message={message} />, container)
    return container
  }

  it('renders thumbnails alongside text for text+image messages', () => {
    const container = renderMessage({
      text: 'what is this?',
      images: [{ data: PNG, mimeType: 'image/png' }],
    })
    const img = container.querySelector<HTMLImageElement>('.user-bubble-image')
    expect(img).toBeTruthy()
    expect(img?.src).toBe(`data:image/png;base64,${PNG}`)
    expect(container.textContent).toContain('what is this?')
  })

  it('renders image-only bubbles without a markdown block', () => {
    const container = renderMessage({
      text: '',
      images: [{ data: PNG, mimeType: 'image/png' }],
    })
    expect(container.querySelectorAll('.user-bubble-image')).toHaveLength(1)
    expect(container.querySelector('.md-content')).toBeNull()
  })

  it('renders multiple images', () => {
    const container = renderMessage({
      text: '',
      images: [
        { data: PNG, mimeType: 'image/png' },
        { data: PNG, mimeType: 'image/jpeg' },
      ],
    })
    const images = container.querySelectorAll<HTMLImageElement>('.user-bubble-image')
    expect(images).toHaveLength(2)
    expect(images[1]?.src).toContain('data:image/jpeg;base64,')
  })
})
