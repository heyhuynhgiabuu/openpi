import { cleanup, render } from '@solidjs/testing-library'
import { afterEach, describe, expect, it } from 'vitest'
import { ToolCallGroup } from '../src/components/conversation/ToolCallGroup'
import { DEFAULT_DISPLAY_PREFERENCES } from '../src/lib/displayPreferences'
import type { ToolCard } from '../src/types/session'

function card(overrides: Partial<ToolCard>): ToolCard {
  return {
    toolCallId: 'call-1',
    toolName: 'read',
    args: { path: 'a.ts' },
    output: 'ok',
    isError: false,
    streaming: false,
    ...overrides,
  }
}

afterEach(cleanup)

describe('ToolCallGroup', () => {
  it('counts a failed task call as failed even when its task artifact says done', () => {
    const cards = [
      card({ toolCallId: 'call-1' }),
      card({
        toolCallId: 'call-2',
        toolName: 'task',
        args: { agent_type: 'scout', description: 'Resume', task_id: 'm1abc-x1y2' },
        output: 'Comparison mode does not support task_id resume.',
        isError: true,
        details: { task_id: 'm1abc-x1y2', agent_type: 'scout', description: 'Resume' },
      }),
    ]
    const { container } = render(() => (
      <ToolCallGroup
        cards={cards}
        hasFinalText
        shouldShimmerTool={() => false}
        resolveTaskStatus={() => 'done'}
        displayPreferences={DEFAULT_DISPLAY_PREFERENCES}
      />
    ))
    const summary = container.querySelector('.tool-group-summary')
    expect(summary?.classList.contains('has-error')).toBe(true)
    // An errored group stays expanded so the failure is visible.
    expect(summary?.getAttribute('aria-expanded')).toBe('true')
  })
})
