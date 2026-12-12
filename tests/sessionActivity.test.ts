import { describe, expect, it } from 'vitest'
import { createLiveProjection } from '../electron/pi/durable/liveProjection'
import {
  isNotableStatus,
  reduceActivity,
  toActivityEvent,
  type ActivityEntry,
} from '../electron/session/sessionActivity'
import {
  ACTIVITY_STATUS_RANK,
  activityEntrySchema,
  activitySnapshotSchema,
  NOTABLE_ACTIVITY_STATUSES,
} from '../src/lib/ipc'

const entry = (over: Partial<ActivityEntry> = {}): ActivityEntry => ({
  conversationId: 1,
  sessionPath: 'durable://1',
  title: 'Session 1',
  status: 'idle',
  since: 0,
  ...over,
})

describe('reduceActivity', () => {
  it.each([
    ['agent_start', 'running'],
    ['auto_retry_start', 'running'],
    ['compaction_start', 'compacting'],
  ] as const)('%s → %s', (type, status) => {
    expect(reduceActivity(entry(), { type }, 10, false).status).toBe(status)
    expect(reduceActivity(entry(), { type }, 10, false).since).toBe(10)
  })

  it('compaction_end restores the pre-compaction status — running only in a run', () => {
    expect(
      reduceActivity(entry({ status: 'compacting' }), { type: 'compaction_end' }, 5, false, {
        inRun: true,
        beforeCompaction: { status: 'running' },
      }).status
    ).toBe('running')
    expect(
      reduceActivity(entry({ status: 'compacting' }), { type: 'compaction_end' }, 5, false, {
        beforeCompaction: { status: 'idle' },
      }).status
    ).toBe('idle')
    expect(
      reduceActivity(entry({ status: 'compacting' }), { type: 'compaction_end' }, 5, false, {
        beforeCompaction: { status: 'unreviewed' },
      }).status
    ).toBe('unreviewed')
    // The interrupted status's reason is restored with it.
    const restored = reduceActivity(
      entry({ status: 'compacting' }),
      { type: 'compaction_end' },
      5,
      false,
      { beforeCompaction: { status: 'error', reason: 'boom' } }
    )
    expect(restored.status).toBe('error')
    expect(restored.reason).toBe('boom')
    // No recorded pre-compaction status: in-run → running, otherwise idle.
    expect(
      reduceActivity(entry({ status: 'compacting' }), { type: 'compaction_end' }, 5, false, {
        inRun: true,
      }).status
    ).toBe('running')
    expect(
      reduceActivity(entry({ status: 'compacting' }), { type: 'compaction_end' }, 5, false).status
    ).toBe('idle')
    expect(
      reduceActivity(entry({ status: 'running' }), { type: 'compaction_end' }, 5, false).status
    ).toBe('running')
  })

  it('compaction_end with errorMessage → error with that reason', () => {
    const failed = reduceActivity(
      entry({ status: 'compacting' }),
      { type: 'compaction_end', errorMessage: 'context overflow' },
      5,
      false,
      { inRun: true, beforeCompaction: { status: 'running' } }
    )
    expect(failed.status).toBe('error')
    expect(failed.reason).toBe('context overflow')
  })

  it('auto_retry_end failure is an error with the final error message', () => {
    const next = reduceActivity(
      entry({ status: 'running' }),
      { type: 'auto_retry_end', success: false, finalError: 'overloaded' },
      5,
      false
    )
    expect(next.status).toBe('error')
    expect(next.reason).toBe('overloaded')
  })

  it('auto_retry_end success keeps the run going', () => {
    expect(
      reduceActivity(
        entry({ status: 'running' }),
        toActivityEvent({ type: 'auto_retry_end', success: true, attempt: 2 }),
        5,
        false
      ).status
    ).toBe('running')
  })

  it('extension_error maps to error with its detail', () => {
    const next = reduceActivity(
      entry({ status: 'running' }),
      toActivityEvent({
        type: 'extension_error',
        extensionPath: 'pi-durable',
        event: 'faulted',
        error: 'boom',
      }),
      5,
      true
    )
    expect(next.status).toBe('error')
    expect(next.reason).toBe('boom')
  })

  it('agent_settled while viewed is idle; in the background it is unreviewed', () => {
    const running = entry({ status: 'running' })
    expect(reduceActivity(running, { type: 'agent_settled' }, 9, true).status).toBe('idle')
    const bg = reduceActivity(running, { type: 'agent_settled' }, 9, false)
    expect(bg.status).toBe('unreviewed')
    expect(bg.since).toBe(9)
  })

  it('ui_prompt events map to needs_input and back', () => {
    const needs = reduceActivity(
      entry({ status: 'running' }),
      { type: 'ui_prompt_start', title: 'Allow rm -rf?' },
      3,
      false
    )
    expect(needs.status).toBe('needs_input')
    expect(needs.reason).toBe('Allow rm -rf?')
    expect(reduceActivity(needs, { type: 'ui_prompt_end' }, 4, false).status).toBe('running')
    // A ui_prompt_end on a conversation not waiting for input is a no-op.
    expect(
      reduceActivity(entry({ status: 'running' }), { type: 'ui_prompt_end' }, 4, false).status
    ).toBe('running')
  })

  it('ignores unrelated events and repeats are identity', () => {
    const e = entry({ status: 'running' })
    expect(reduceActivity(e, { type: 'turn_start' }, 1, false)).toBe(e)
    expect(reduceActivity(e, { type: 'agent_start' }, 1, false)).toBe(e)
  })
})

describe('priority and notability', () => {
  it('ranks statuses needs_input > error > running > compacting > unreviewed > idle', () => {
    const ordered = (
      ['needs_input', 'error', 'running', 'compacting', 'unreviewed', 'idle'] as const
    ).map((s) => ACTIVITY_STATUS_RANK[s])
    expect(ordered).toEqual([...ordered].sort((a, b) => a - b))
  })

  it('only needs_input, error and unreviewed are notable', () => {
    for (const s of ['needs_input', 'error', 'unreviewed'] as const) {
      expect(isNotableStatus(s)).toBe(true)
      expect(NOTABLE_ACTIVITY_STATUSES.has(s)).toBe(true)
    }
    for (const s of ['running', 'compacting', 'idle'] as const) {
      expect(isNotableStatus(s)).toBe(false)
    }
  })
})

describe('toActivityEvent', () => {
  it('narrows a raw wire event without casts', () => {
    const raw: Record<string, unknown> = {
      type: 'auto_retry_end',
      success: false,
      finalError: 'x',
      attempt: 3,
      nested: { junk: true },
    }
    expect(toActivityEvent(raw)).toEqual({
      type: 'auto_retry_end',
      success: false,
      finalError: 'x',
    })
  })

  it('defaults a missing type to the empty string', () => {
    expect(toActivityEvent({}).type).toBe('')
  })
})

describe('IPC schema round-trip', () => {
  it('round-trips an entry and a snapshot', () => {
    const e = activityEntrySchema.parse(entry({ status: 'error', reason: 'x', since: 42 }))
    expect(e.status).toBe('error')
    const snap = activitySnapshotSchema.parse([e])
    expect(snap).toHaveLength(1)
  })

  it('rejects over-long fields and unknown statuses', () => {
    expect(() => activityEntrySchema.parse(entry({ title: 'x'.repeat(201) }))).toThrow()
    expect(() => activityEntrySchema.parse({ ...entry(), status: 'mystery' })).toThrow()
  })
})

describe('reduceActivity — settle semantics', () => {
  const batch = (events: { type: string; [k: string]: unknown }[], active = false) =>
    events.reduce((e, raw) => reduceActivity(e, toActivityEvent(raw), 1, active), entry())

  it('extension_error in the same batch as agent_end + agent_settled stays error', () => {
    const result = batch([
      { type: 'extension_error', error: 'faulted' },
      { type: 'agent_end' },
      { type: 'agent_settled' },
    ])
    expect(result.status).toBe('error')
    expect(result.reason).toBe('faulted')
  })

  it('agent_settled carrying a run failure → error with the failure reason', () => {
    const result = batch([
      { type: 'agent_settled', runFailure: { reason: 'model_error', detail: '429' } },
    ])
    expect(result.status).toBe('error')
    expect(result.reason).toBe('429')
  })

  it('aborted settle → idle (user stop is never notable), even on an error entry', () => {
    const result = batch([{ type: 'agent_settled', aborted: true }])
    expect(result.status).toBe('idle')
  })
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
