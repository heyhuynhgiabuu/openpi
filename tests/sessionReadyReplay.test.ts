import { describe, expect, it, vi } from 'vitest'
import { createReplayChannel } from '../electron/preload/sessionReadyReplay'

function channel() {
  let emit: (raw: unknown) => void = () => undefined
  const replay = createReplayChannel<string>(
    (onRaw) => {
      emit = onRaw
    },
    (raw) => (typeof raw === 'string' ? raw : null)
  )
  return { replay, emit: (raw: unknown) => emit(raw) }
}

describe('preload SESSION_READY replay', () => {
  it('replays a payload that arrived before anyone subscribed', async () => {
    const { replay, emit } = channel()
    emit('ready-1')
    const late = vi.fn()
    replay.subscribe(late)
    await Promise.resolve()
    expect(late).toHaveBeenCalledWith('ready-1')
  })

  it('replays to every late subscriber until a newer payload is delivered live', async () => {
    const { replay, emit } = channel()
    emit('ready-1')
    const first = vi.fn()
    const second = vi.fn()
    replay.subscribe(first)
    replay.subscribe(second)
    await Promise.resolve()
    expect(first).toHaveBeenCalledWith('ready-1')
    expect(second).toHaveBeenCalledWith('ready-1')

    emit('ready-2')
    const third = vi.fn()
    replay.subscribe(third)
    await Promise.resolve()
    expect(third).not.toHaveBeenCalled()
    expect(first).toHaveBeenLastCalledWith('ready-2')
  })

  it('drops invalid payloads and does not replay to an unsubscribed listener', async () => {
    const { replay, emit } = channel()
    emit(42)
    const listener = vi.fn()
    replay.subscribe(listener)()
    emit('ready-1')
    const unsubscribed = vi.fn()
    replay.subscribe(unsubscribed)()
    await Promise.resolve()
    expect(listener).not.toHaveBeenCalled()
    expect(unsubscribed).not.toHaveBeenCalled()
  })
})
