import { describe, expect, it } from 'vitest'
import { createLiveProjection } from '../electron/pi/durable/liveProjection'
import {
  reduceActivity,
  toActivityEvent,
  type ActivityEntry,
} from '../electron/session/sessionActivity'

const entry = (over: Partial<ActivityEntry> = {}): ActivityEntry => ({
  conversationId: 1,
  sessionPath: 'durable://1',
  title: 'Session 1',
  status: 'idle',
  since: 0,
  ...over,
})

describe('liveProjection → reduceActivity (real wire events)', () => {
  const LIVE = 'pi.live'
  const feedDocs = (
    batches: { docs: Record<string, unknown>; entries?: never[] }[],
    active = false
  ) => {
    const project = createLiveProjection()
    let state = entry()
    for (const { docs, entries = [] } of batches) {
      for (const raw of project(docs, entries)) {
        state = reduceActivity(state, toActivityEvent(raw), 1, active)
      }
    }
    return state
  }
  const run = { run: { taskId: 1, inputs: [], turns: 0 } }

  it('a model_error with no retry surfaces as error on the settle', () => {
    const state = feedDocs([
      { docs: {} },
      { docs: { [LIVE]: run } },
      { docs: { [LIVE]: { runFailure: { taskId: 1, reason: 'model_error', detail: 'no key' } } } },
    ])
    expect(state.status).toBe('error')
    expect(state.reason).toBe('no key')
  })

  it('an aborted run settles idle and never notable', () => {
    const state = feedDocs([
      { docs: {} },
      { docs: { [LIVE]: run } },
      { docs: { [LIVE]: { runFailure: { taskId: 1, reason: 'aborted' } } } },
    ])
    expect(state.status).toBe('idle')
  })

  it('a faulted run reports extension_error and the settle keeps it error', () => {
    const state = feedDocs([
      { docs: {} },
      { docs: { [LIVE]: run } },
      { docs: { [LIVE]: { runFailure: { taskId: 1, reason: 'faulted', detail: 'crash' } } } },
    ])
    expect(state.status).toBe('error')
    expect(state.reason).toBe('crash')
  })

  it('a clean background settle still lands unreviewed; active stays idle', () => {
    const docs = [{ docs: {} }, { docs: { [LIVE]: run } }, { docs: { [LIVE]: {} } }]
    expect(feedDocs(docs).status).toBe('unreviewed')
    expect(feedDocs(docs, true).status).toBe('idle')
  })
})

describe('reduceActivity — compaction edge cases', () => {
  it("'Nothing to compact' is informational — restores the interrupted status", () => {
    const result = reduceActivity(
      entry({ status: 'compacting' }),
      { type: 'compaction_end', errorMessage: 'Nothing to compact (session too small)' },
      5,
      false,
      { beforeCompaction: { status: 'error', reason: 'boom' } }
    )
    expect(result.status).toBe('error')
    expect(result.reason).toBe('boom')
  })
})
