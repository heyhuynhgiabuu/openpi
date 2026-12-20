// @vitest-environment jsdom
import { render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'
import { ExtensionUiDialog } from '../src/components/ExtensionUiDialog'
import { WorkspaceTrustBanner } from '../src/components/customizations/CustomizationsChrome'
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

  it('renders workspace/session/subagent attribution when context is present', () => {
    const req: ExtensionUiRequest = {
      id: 'gate:4:k4',
      method: 'confirm',
      title: 'Confirm bash command',
      message: 'echo hi',
      context: {
        conversationId: 4,
        rootConversationId: 1,
        workspaceName: 'openpi',
        sessionTitle: 'Hardening',
        subagentName: '#4',
      },
    }
    const { getByText } = render(() => (
      <ExtensionUiDialog
        request={req}
        onConfirm={vi.fn()}
        onSelect={vi.fn()}
        onInput={vi.fn()}
        onApply={vi.fn()}
        onCancel={vi.fn()}
      />
    ))
    expect(getByText('openpi · Hardening · Subagent: #4')).toBeTruthy()
  })

  it('renders attribution on preapply_review and select dialogs (P1-5)', () => {
    const preapplyReq: ExtensionUiRequest = {
      id: 'gate:5:k5',
      method: 'preapply_review',
      title: 'Review edit to app.ts',
      review: {
        path: 'app.ts',
        summary: '1 hunk',
        hunks: [{ diff: '-old\n+new', added: 1, removed: 1 }],
      },
      context: {
        conversationId: 5,
        workspaceName: 'openpi',
        sessionTitle: 'Refactor',
      },
    }
    const { getByText: getPreapplyText } = render(() => (
      <ExtensionUiDialog
        request={preapplyReq}
        onConfirm={vi.fn()}
        onSelect={vi.fn()}
        onInput={vi.fn()}
        onApply={vi.fn()}
        onCancel={vi.fn()}
      />
    ))
    expect(getPreapplyText('openpi · Refactor')).toBeTruthy()

    const selectReq: ExtensionUiRequest = {
      id: 'gate:6:k6',
      method: 'select',
      title: 'Choose target',
      options: ['A', 'B'],
      context: {
        conversationId: 6,
        workspaceName: 'openpi',
        subagentName: 'worker',
      },
    }
    const { getByText: getSelectText } = render(() => (
      <ExtensionUiDialog
        request={selectReq}
        onConfirm={vi.fn()}
        onSelect={vi.fn()}
        onInput={vi.fn()}
        onApply={vi.fn()}
        onCancel={vi.fn()}
      />
    ))
    expect(getSelectText('openpi · Subagent: worker')).toBeTruthy()
  })

  it('renders WorkspaceTrustBanner for non-extension .pi config items (P1-2)', () => {
    const { getByText } = render(() => (
      <WorkspaceTrustBanner
        visible={true}
        projectExtensions={[]}
        projectTrustItems={[{ kind: 'mcp', label: '.pi/mcp.json (project MCP servers)' }]}
        pendingConfirm={true}
        onTrust={vi.fn()}
        onCancelConfirm={vi.fn()}
      />
    ))
    expect(getByText('.pi/mcp.json (project MCP servers)')).toBeTruthy()
    expect(getByText('Confirm trust')).toBeTruthy()
  })

  it('renders confirm message in pre.ask-modal-code and distinct No/Yes button variants', () => {
    const req: ExtensionUiRequest = {
      id: 'gate:7:k7',
      method: 'confirm',
      title: 'Allow shell command during Plan mode?',
      message: 'git status --short',
    }
    const { container, getByRole, queryByRole } = render(() => (
      <ExtensionUiDialog
        request={req}
        onConfirm={vi.fn()}
        onSelect={vi.fn()}
        onInput={vi.fn()}
        onApply={vi.fn()}
        onCancel={vi.fn()}
      />
    ))

    const overlay = container.querySelector('.extension-ui-overlay')
    expect(overlay).not.toBeNull()
    expect(overlay?.classList.contains('ask-overlay')).toBe(false)
    const modal = container.querySelector('.ask-modal')
    const title = container.querySelector('.ask-modal-title')
    expect(modal?.getAttribute('aria-labelledby')).toBe(title?.getAttribute('id'))
    const code = container.querySelector('.ask-modal-body pre.ask-modal-code')
    expect(code?.textContent).toBe('git status --short')
    expect(queryByRole('button', { name: 'Cancel' })).toBeNull()
    expect(getByRole('button', { name: 'No' }).className).toContain('ask-btn-secondary')
    expect(getByRole('button', { name: 'Yes' }).className).toContain('ask-btn-primary')
  })
})
