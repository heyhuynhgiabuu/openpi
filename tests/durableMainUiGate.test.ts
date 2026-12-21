import { describe, expect, it, vi } from 'vitest'
import type { SidecarMessage } from '../electron/pi/hostProtocol'
import { createMainExtensionUiGate } from '../electron/session/durableMainUiGate'
import type { ExtensionUiRequest } from '../src/lib/extensionUiTypes'

/**
 * The main-process UI gate is where every policy/review prompt funnels: it must report each
 * prompt's open and close to the activity tracker, scoped to the conversation that asked (#316).
 */

const request: ExtensionUiRequest = {
  id: 'req-1',
  method: 'confirm',
  title: 'Confirm write on protected path',
}

function world() {
  const sent: SidecarMessage[] = []
  const prompts: Array<{ conversationId: number | undefined; phase: string; title: string }> = []
  const gate = createMainExtensionUiGate({
    emitSidecarMessage: (message) => sent.push(message),
    log: vi.fn(),
    onPrompt: (conversationId, phase, req) =>
      prompts.push({ conversationId, phase, title: req.title }),
  })
  return { gate, sent, prompts }
}

const sessionEvents = (sent: SidecarMessage[]): Array<Record<string, unknown>> =>
  sent
    .filter(
      (m): m is { type: 'session_event'; event: Record<string, unknown> } =>
        m.type === 'session_event'
    )
    .map((m) => m.event)

describe('main extension UI gate — prompt reporting', () => {
  it('reports start and end to onPrompt with the asking conversation id', async () => {
    const { gate, sent, prompts } = world()
    const pending = gate.ask(request, undefined, 7)
    expect(prompts).toEqual([{ conversationId: 7, phase: 'start', title: request.title }])
    expect(gate.resolve({ id: 'req-1', confirmed: true })).toBe(true)
    await expect(pending).resolves.toEqual({ id: 'req-1', confirmed: true })
    expect(prompts.map((p) => p.phase)).toEqual(['start', 'end'])

    const events = sessionEvents(sent)
    expect(events.map((e) => e.type)).toEqual(['ui_prompt_start', 'ui_prompt_end'])
    expect(events[0]?.conversationId).toBe(7)
    expect(events[1]?.conversationId).toBe(7)
  })

  it('omits conversationId from the emitted events when the caller has none', async () => {
    const { gate, sent, prompts } = world()
    const pending = gate.ask(request)
    gate.resolve({ id: 'req-1', confirmed: true })
    await pending
    expect(prompts).toEqual([
      { conversationId: undefined, phase: 'start', title: request.title },
      { conversationId: undefined, phase: 'end', title: request.title },
    ])
    for (const event of sessionEvents(sent)) expect('conversationId' in event).toBe(false)
  })

  it('reports an end for every prompt cancelAll settles', async () => {
    const { gate, prompts } = world()
    const pending = gate.ask(request, undefined, 4)
    gate.cancelAll()
    await expect(pending).resolves.toMatchObject({ cancelled: true })
    expect(prompts.map((p) => [p.conversationId, p.phase])).toEqual([
      [4, 'start'],
      [4, 'end'],
    ])
  })

  it('resolveAsync awaits durable delivery, returns false on rejection with log, and handles volatile asks', async () => {
    const log = vi.fn()
    const gate = createMainExtensionUiGate({ emitSidecarMessage: vi.fn(), log })
    const volatile = gate.ask(request, undefined, 1)
    await expect(gate.resolveAsync({ id: 'req-1', confirmed: true })).resolves.toBe(true)
    await expect(volatile).resolves.toEqual({ id: 'req-1', confirmed: true })

    let finish: (ok: boolean) => void = () => {}
    gate.bindDurableResolver(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve
        })
    )
    let settled = false
    const pendingDurable = gate.resolveAsync({ id: 'gate:42', confirmed: true }).then((ok) => {
      settled = true
      return ok
    })
    await Promise.resolve()
    expect(settled).toBe(false)
    finish(true)
    await expect(pendingDurable).resolves.toBe(true)

    gate.bindDurableResolver(async () => {
      throw new Error('disk full')
    })
    await expect(gate.resolveAsync({ id: 'gate:43', confirmed: true })).resolves.toBe(false)
    expect(log).toHaveBeenCalledWith('error', expect.stringContaining('disk full'))
  })
})
