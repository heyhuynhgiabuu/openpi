import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node'
import { describe, expect, it } from 'vitest'
import { NOTHING_TO_COMPACT } from '../electron/pi/durable/compaction'
import { createActivityTracker, type SubscribeFn } from '../electron/session/activityTracker'
import {
  notificationSnippet,
  snippetFromAgentEndMessages,
  type NotificationCapture,
} from '../electron/session/notificationCapture'
import { createNotificationStore } from '../electron/session/notificationStore'
import type { ActivityEvent } from '../electron/session/sessionActivity'
import { runMigrations } from '../electron/session/sessionMigration'

const assistantText = (text: string) => ({
  role: 'assistant',
  content: [
    { type: 'thinking', thinking: 'internal scratchpad' },
    { type: 'text', text },
  ],
  api: 'faux',
  provider: 'faux',
  model: 'faux-model',
  usage: {},
  stopReason: 'stop',
  timestamp: 1,
})

const userText = (text: string) => ({
  role: 'user',
  content: text,
  timestamp: 0,
})

function agentEnd(text: string): ActivityEvent {
  return {
    type: 'agent_end',
    messages: [userText('ship it'), assistantText(text)],
    willRetry: false,
  }
}

interface TrackerWorld {
  emit: (id: number, event: ActivityEvent) => void
  captures: NotificationCapture[]
  tracker: ReturnType<typeof createActivityTracker>
}

function makeTrackerWorld(onCapture?: (input: NotificationCapture) => void): TrackerWorld {
  const listeners = new Map<number, Set<(event: ActivityEvent) => void>>()
  const captures: NotificationCapture[] = []
  let now = Date.UTC(2026, 1, 1)
  const subscribe: SubscribeFn = async (id, onEvent) => {
    let set = listeners.get(id)
    if (!set) listeners.set(id, (set = new Set()))
    set.add(onEvent)
    return async () => {
      set.delete(onEvent)
    }
  }
  const tracker = createActivityTracker({
    subscribe,
    resolveMeta: (id) => ({ sessionPath: `durable://${id}`, title: `Session ${id}` }),
    onUpdate: () => undefined,
    notify: () => undefined,
    captureNotification: (input) => {
      captures.push(input)
      onCapture?.(input)
    },
    now: () => {
      now += 1000
      return now
    },
  })
  return {
    tracker,
    captures,
    emit: (id, event) => {
      for (const cb of listeners.get(id) ?? []) cb(event)
    },
  }
}

describe('snippetFromAgentEndMessages', () => {
  it('uses the first paragraph of the last assistant text and ignores thinking blocks', () => {
    const snippet = snippetFromAgentEndMessages([
      userText('do the thing'),
      assistantText('First paragraph is the preview.\n\nSecond paragraph stays out.'),
    ])
    expect(snippet).toBe('First paragraph is the preview.')
  })

  it('walks back past assistant messages with no text and hard-caps at 200 chars', () => {
    const long = `>${'x'.repeat(240)}`
    const snippet = snippetFromAgentEndMessages([
      assistantText(long),
      { ...assistantText(''), content: [{ type: 'tool_use', id: 't', name: 'read' }] },
    ])
    expect(snippet).toHaveLength(200)
    expect(snippet?.endsWith('…')).toBe(true)
  })

  it('returns null when the payload has no assistant text', () => {
    expect(snippetFromAgentEndMessages([userText('hello')])).toBeNull()
    expect(snippetFromAgentEndMessages(undefined)).toBeNull()
  })

  it('uses run text only for terminal run rows and reasons for attention rows', () => {
    expect(notificationSnippet('finished', 'assistant text', undefined)).toBe('assistant text')
    expect(notificationSnippet('aborted', 'assistant text', undefined)).toBe('assistant text')
    expect(notificationSnippet('needs_input', 'stale run text', 'Allow?')).toBe('Allow?')
    expect(notificationSnippet('error', 'stale run text', 'boom')).toBe('boom')
    expect(notificationSnippet('needs_input', undefined, undefined)).toBe('Waiting for input')
    expect(notificationSnippet('error', undefined, undefined)).toBe('Run failed')
  })
})

describe('activityTracker notification capture', () => {
  it('captures exactly one finished row for a background settle with the agent_end snippet', async () => {
    const world = makeTrackerWorld()
    await world.tracker.sync([1, 2])
    world.tracker.setActive(1)

    world.emit(2, { type: 'agent_start' })
    world.emit(2, agentEnd('Implemented the migration.\n\nTests are green.'))
    world.emit(2, { type: 'agent_settled', aborted: false })

    expect(world.captures).toHaveLength(1)
    expect(world.captures[0]).toMatchObject({
      conversationId: 2,
      sessionPath: 'durable://2',
      kind: 'finished',
      title: 'Session 2',
      snippet: 'Implemented the migration.',
      reason: null,
    })
    expect(Number.isFinite(Date.parse(world.captures[0]?.createdAt ?? ''))).toBe(true)
  })

  it('captures no row for a foreground completion', async () => {
    const world = makeTrackerWorld()
    await world.tracker.sync([1])
    world.tracker.setActive(1)

    world.emit(1, { type: 'agent_start' })
    world.emit(1, agentEnd('visible while foreground'))
    world.emit(1, { type: 'agent_settled', aborted: false })

    expect(world.captures).toEqual([])
  })

  it('captures background needs_input and error rows with reason fallback snippets', async () => {
    const world = makeTrackerWorld()
    await world.tracker.sync([1, 2])
    world.tracker.setActive(1)

    world.emit(2, { type: 'ui_prompt_start', title: 'Allow deleting build artifacts?' })
    world.emit(2, { type: 'ui_prompt_end' })
    world.emit(2, { type: 'extension_error', error: 'provider exploded' })

    expect(world.captures.map((capture) => [capture.kind, capture.snippet])).toEqual([
      ['needs_input', 'Allow deleting build artifacts?'],
      ['error', 'provider exploded'],
    ])
    expect(world.captures.map((capture) => capture.reason)).toEqual([
      'Allow deleting build artifacts?',
      'provider exploded',
    ])
  })

  it('captures an aborted background settle and reuses the last assistant snippet', async () => {
    const world = makeTrackerWorld()
    await world.tracker.sync([1, 2])
    world.tracker.setActive(1)

    world.emit(2, { type: 'agent_start' })
    world.emit(2, agentEnd('Partial answer before stop.'))
    world.emit(2, { type: 'agent_settled', aborted: true })

    expect(world.captures).toHaveLength(1)
    expect(world.captures[0]).toMatchObject({
      kind: 'aborted',
      snippet: 'Partial answer before stop.',
    })
  })

  it('manual compaction restores unreviewed, needs_input, and error without recapturing them', async () => {
    const world = makeTrackerWorld()
    await world.tracker.sync([1, 2, 3, 4])
    world.tracker.setActive(1)

    world.emit(2, { type: 'agent_start' })
    world.emit(2, agentEnd('Real answer preserved.'))
    world.emit(2, { type: 'agent_settled', aborted: false })
    world.emit(3, { type: 'ui_prompt_start', title: 'Allow the mutation?' })
    world.emit(4, { type: 'extension_error', error: 'provider exploded' })
    expect(world.captures.map((capture) => capture.kind)).toEqual([
      'finished',
      'needs_input',
      'error',
    ])

    for (const id of [2, 3, 4]) {
      world.emit(id, { type: 'compaction_start' })
      world.emit(id, { type: 'compaction_end', errorMessage: NOTHING_TO_COMPACT })
    }

    expect(world.captures).toHaveLength(3)
    expect(world.captures[0]?.snippet).toBe('Real answer preserved.')
    const statuses = new Map(
      world.tracker.snapshot().map((entry) => [entry.conversationId, entry.status])
    )
    expect(statuses.get(2)).toBe('unreviewed')
    expect(statuses.get(3)).toBe('needs_input')
    expect(statuses.get(4)).toBe('error')
  })

  it('a second background finish emits a replacement capture; sqlite dedupe leaves one unread row', async () => {
    const db = await openNodeSqliteDatabase(':memory:')
    await runMigrations(db)
    try {
      const store = createNotificationStore(db)
      const world = makeTrackerWorld((input) => {
        void store.insert(input)
      })
      await world.tracker.sync([1, 2])
      world.tracker.setActive(1)
      const finishRun = (text: string) => {
        world.emit(2, { type: 'agent_start' })
        world.emit(2, agentEnd(text))
        world.emit(2, { type: 'agent_settled', aborted: false })
      }

      finishRun('first answer')
      finishRun('second answer')
      await new Promise((resolve) => setTimeout(resolve, 0))
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(world.captures).toHaveLength(2)
      const rows = await store.list()
      expect(rows).toHaveLength(1)
      expect(rows[0]?.snippet).toBe('second answer')
      expect(await store.unreadCount()).toBe(1)
    } finally {
      await db.close()
    }
  })
})

describe('capture does not move reducer semantics', () => {
  it('the pure reducer still maps viewed settles to idle and background settles to unreviewed', async () => {
    const world = makeTrackerWorld()
    await world.tracker.sync([1, 2])
    world.tracker.setActive(1)
    world.emit(1, { type: 'agent_start' })
    world.emit(1, { type: 'agent_settled', aborted: false })
    world.emit(2, { type: 'agent_start' })
    world.emit(2, { type: 'agent_settled', aborted: false })

    expect(world.tracker.snapshot().find((entry) => entry.conversationId === 1)?.status).toBe(
      'idle'
    )
    expect(world.tracker.snapshot().find((entry) => entry.conversationId === 2)?.status).toBe(
      'unreviewed'
    )
  })
})
