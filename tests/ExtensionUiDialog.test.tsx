// @vitest-environment jsdom
import { render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'
import { ExtensionUiDialog } from '../src/components/ExtensionUiDialog'
import type { ExtensionUiRequest } from '../src/lib/extensionUiTypes'

describe('ExtensionUiDialog — keyed back-to-back gate transitions (P0-5)', () => {
  it('updates title, message, and rememberOptions cleanly when switching gates without null gap', () => {
    const gate1: ExtensionUiRequest = {
      id: 'gate:1:k1',
      method: 'confirm',
      title: 'First gate title',
      message: 'First gate body',
      rememberOptions: [{ scope: 'conversation', label: 'Allow for conversation' }],
    }
    const gate2: ExtensionUiRequest = {
      id: 'gate:2:k2',
      method: 'confirm',
      title: 'Second gate title',
      message: 'Second gate body',
      rememberOptions: [
        { scope: 'conversation', label: 'Allow for conversation' },
        { scope: 'always', label: 'Always allow' },
      ],
    }

    const [request, setRequest] = createSignal<ExtensionUiRequest | null>(gate1)
    const { getByText, queryByText } = render(() => (
      <ExtensionUiDialog
        request={request()}
        onConfirm={vi.fn()}
        onSelect={vi.fn()}
        onInput={vi.fn()}
        onApply={vi.fn()}
        onCancel={vi.fn()}
      />
    ))

    expect(getByText('First gate title')).toBeTruthy()
    expect(getByText('First gate body')).toBeTruthy()
    expect(queryByText('Always allow')).toBeNull()

    setRequest(gate2)
    flush()
    expect(queryByText('First gate title')).toBeNull()
    expect(getByText('Second gate title')).toBeTruthy()
    expect(getByText('Second gate body')).toBeTruthy()
    expect(getByText('Always allow')).toBeTruthy()
  })
})
