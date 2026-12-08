import { describe, expect, it } from 'vitest'
import { createLiveProjection } from '../electron/pi/durable/liveProjection'
import { conversationId, entryId } from './helpers/wireEvents'

const LIVE = 'pi.live'
const INBOX = 'pi.inbox'

describe('createLiveProjection inbox and deferred compaction', () => {
  it('defers compaction_end when a non-blocking compaction queues its write in InboxDoc', () => {
    const project = createLiveProjection()
    project({}, [])

    const started = project({ [LIVE]: { compactions: [{ taskId: 5, trigger: 'threshold' }] } }, [])
    expect(started.map((e) => e.type)).toEqual(['compaction_start'])

    const queued = project(
      {
        [LIVE]: { compactions: [] },
        [INBOX]: { items: [{ id: 20, mode: 'write', entry: { kind: 'pi.compaction' } }] },
      },
      []
    )
    expect(queued.filter((e) => e.type === 'compaction_end')).toEqual([])

    const committed = project({ [LIVE]: {}, [INBOX]: { items: [] } }, [
      {
        id: entryId(9),
        conversationId: conversationId(1),
        kind: 'pi.compaction',
        model: [{ role: 'user', content: 'COMPACT SUMMARY', timestamp: 1_000 }],
      },
    ])
    expect(committed.find((e) => e.type === 'compaction_end')).toMatchObject({
      reason: 'threshold',
      result: { summary: 'COMPACT SUMMARY' },
    })
  })

  it('emits agent_settled if queued inbox items are withdrawn after a run ends', () => {
    const project = createLiveProjection()
    project({}, [])

    project(
      {
        [LIVE]: { run: { taskId: 1, inputs: [], turns: 0 } },
        [INBOX]: { items: [{ id: 10, mode: 'followUp', content: 'later' }] },
      },
      []
    )
    const ended = project(
      { [LIVE]: {}, [INBOX]: { items: [{ id: 10, mode: 'followUp', content: 'later' }] } },
      []
    )
    expect(ended.map((e) => e.type)).toEqual(['agent_end'])

    const withdrawn = project({ [LIVE]: {}, [INBOX]: { items: [] } }, [])
    expect(withdrawn.find((e) => e.type === 'agent_settled')).toEqual({
      type: 'agent_settled',
      aborted: false,
    })
  })
})
