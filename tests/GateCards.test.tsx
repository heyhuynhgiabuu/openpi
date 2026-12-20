import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { afterEach, expect, it, vi } from 'vitest'
import { GateCards } from '../pwa/GateCards'
import { api, ApiError, type RemoteGate } from '../pwa/api'

const review = {
  path: 'src/example.ts',
  summary: 'Two edits',
  hunks: [
    { diff: '-old\n+new', removed: 1, added: 1 },
    { diff: '+<script>text only</script>', removed: 0, added: 1 },
  ],
}

const askPayload = {
  kind: 'ask_question' as const,
  questions: [
    {
      question: 'Pick mode <script>alert(1)</script>',
      options: ['(Recommended) Fast <img src=x onerror=alert(1)>', 'Thorough'],
    },
    {
      question: 'Select targets',
      options: ['macOS', 'Linux'],
      isMultiSelect: true,
    },
  ],
}

function setup(payload?: unknown, controlEnabled?: boolean) {
  const gate: RemoteGate = {
    id: 'gate-1',
    kind: payload === askPayload ? 'input' : 'confirm',
    title: 'Review changes',
    summary: 'Two edits',
    createdAt: 0,
    expiresAt: 9999999999999,
    gateToken: 'one-time-token',
    payload,
  }
  const decide = vi.spyOn(api, 'decideGate').mockResolvedValue({})
  return {
    decide,
    ...render(() => (
      <GateCards
        state={{ pending: [gate], notice: '' }}
        controlEnabled={controlEnabled}
        onUnauthenticated={() => {}}
      />
    )),
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('shows every diff as text and Approve all submits all hunk indexes', () => {
  const { getByRole, getByText, container, decide } = setup(review)
  const approve = getByRole('button', { name: 'Approve all 2 hunks' })
  expect(getByText(review.path)).toBeTruthy()
  expect([...container.querySelectorAll('pre')].map((pre) => pre.textContent)).toEqual(
    review.hunks.map((hunk) => hunk.diff)
  )
  expect(container.querySelector('script')).toBeNull()
  fireEvent.click(approve)
  expect(decide).toHaveBeenCalledWith('gate-1', true, 'one-time-token', [0, 1])
})

it('keeps ordinary confirmations available without hunk indexes', () => {
  const { getByRole, decide } = setup()
  fireEvent.click(getByRole('button', { name: 'Approve' }))
  expect(decide).toHaveBeenCalledWith('gate-1', true, 'one-time-token', undefined)
})

it.each([{ hunks: [] }, { ...review, hunks: [{ diff: 42 }] }, null])(
  'blocks approval of an invalid review payload but still permits denial (%j)',
  (payload) => {
    const { getByRole, getByText, decide } = setup(payload)
    expect(getByText('Review unavailable. Deny or review on the desktop.')).toBeTruthy()
    expect(getByRole('button', { name: 'Approve' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(getByRole('button', { name: 'Approve' }))
    expect(decide).not.toHaveBeenCalled()
    fireEvent.click(getByRole('button', { name: 'Deny' }))
    expect(decide).toHaveBeenCalledWith('gate-1', false, 'one-time-token', undefined)
  }
)

it('renders ask_question as plain text, disables Other when control is off, and submits raw options', () => {
  const { getByLabelText, getByRole, getByText, container, decide } = setup(askPayload, false)
  expect(container.querySelector('script')).toBeNull()
  expect(container.querySelector('img')).toBeNull()
  expect(getByText('Recommended')).toBeTruthy()
  expect(getByText('Enable Remote control on desktop to send custom text.')).toBeTruthy()
  expect(getByLabelText('Other answer for question 1').hasAttribute('disabled')).toBe(true)

  fireEvent.click(getByLabelText(/Fast <img/))
  fireEvent.click(getByLabelText('macOS'))
  fireEvent.click(getByLabelText('Linux'))
  flush()
  fireEvent.click(getByRole('button', { name: 'Submit answers' }))

  expect(decide).toHaveBeenCalledWith('gate-1', true, 'one-time-token', undefined, [
    { questionIndex: 0, selected: ['(Recommended) Fast <img src=x onerror=alert(1)>'] },
    { questionIndex: 1, selected: ['macOS', 'Linux'] },
  ])
})

it('enables Other when controlEnabled is true, supports Skip and Dismiss', () => {
  const { getByLabelText, getByRole, getAllByRole, decide } = setup(askPayload, true)
  const other = getByLabelText('Other answer for question 1') as HTMLInputElement
  expect(other.hasAttribute('disabled')).toBe(false)
  fireEvent.input(other, { target: { value: 'Custom path' } })
  fireEvent.click(getAllByRole('button', { name: 'Skip' })[1])
  flush()
  fireEvent.click(getByRole('button', { name: 'Submit answers' }))

  expect(decide).toHaveBeenCalledWith('gate-1', true, 'one-time-token', undefined, [
    { questionIndex: 0, selected: [], other: 'Custom path' },
    { questionIndex: 1, selected: [], skipped: true },
  ])

  fireEvent.click(getByRole('button', { name: 'Dismiss' }))
  expect(decide).toHaveBeenLastCalledWith('gate-1', false, 'one-time-token', undefined)
})

it('surfaces 403 and 413 errors without dropping the ask_question card', async () => {
  const { getByLabelText, getByRole, findByText, decide } = setup(askPayload, true)
  decide.mockRejectedValueOnce(new ApiError(403, 'remote_control_disabled'))
  fireEvent.input(getByLabelText('Other answer for question 1'), { target: { value: 'hi' } })
  flush()
  fireEvent.click(getByRole('button', { name: 'Submit answers' }))
  expect(
    await findByText('Custom "Other" text requires Remote control to be enabled on desktop.')
  ).toBeTruthy()
  expect(getByRole('button', { name: 'Submit answers' })).toBeTruthy()

  decide.mockRejectedValueOnce(new ApiError(413, 'body_too_large'))
  flush()
  fireEvent.click(getByRole('button', { name: 'Submit answers' }))
  expect(
    await findByText('Answer is too large (64 KB limit). Shorten your "Other" text and try again.')
  ).toBeTruthy()
})

it('preserves drafts across cloned gate_update refreshes, shows long single questions, and hides stale Other when control turns off', () => {
  const longText = `Choose strategy: ${'details '.repeat(20).trim()}`
  const longAskPayload = {
    kind: 'ask_question' as const,
    questions: [{ question: longText, options: ['Option A', 'Option B'] }],
  }
  const makeGate = (): RemoteGate => ({
    id: 'gate-keyed',
    kind: 'input',
    title: longText.slice(0, 120),
    summary: '1 question — awaiting answer',
    createdAt: 0,
    expiresAt: 9999999999999,
    gateToken: 'one-time-token',
    payload: longAskPayload,
  })
  const [gates, setGates] = createSignal<RemoteGate[]>([makeGate()])
  const [controlEnabled, setControlEnabled] = createSignal(true)
  const decide = vi.spyOn(api, 'decideGate').mockResolvedValue({})

  const { getByLabelText, getByRole, getByText } = render(() => (
    <GateCards
      state={{
        get pending() {
          return gates()
        },
        notice: '',
      }}
      controlEnabled={controlEnabled()}
      onUnauthenticated={() => {}}
    />
  ))

  // Full >120-char single question text is visible even though title is truncated.
  expect(getByText(longText)).toBeTruthy()

  // Single-select radio clears Other; typing Other clears single-select radio.
  const optA = getByLabelText('Option A') as HTMLInputElement
  const other = getByLabelText('Other answer for question 1') as HTMLInputElement
  fireEvent.click(optA)
  flush()
  fireEvent.input(other, { target: { value: 'Draft text' } })
  flush()
  expect(optA.checked).toBe(false)
  expect(other.value).toBe('Draft text')

  // Replace array with a fresh cloned gate object (simulating SSE gate_update) while focused.
  other.focus()
  expect(document.activeElement).toBe(other)
  setGates([makeGate()])
  flush()
  const otherAfterUpdate = getByLabelText('Other answer for question 1') as HTMLInputElement
  expect(otherAfterUpdate).toBe(other)
  expect(document.activeElement).toBe(other)
  expect(otherAfterUpdate.value).toBe('Draft text')

  // Disabling Remote control clears displayed Other text and disables submit when nothing else is picked.
  setControlEnabled(false)
  flush()
  expect((getByLabelText('Other answer for question 1') as HTMLInputElement).value).toBe('')
  expect(getByRole('button', { name: 'Submit answers' }).hasAttribute('disabled')).toBe(true)
  expect(decide).not.toHaveBeenCalled()
})
