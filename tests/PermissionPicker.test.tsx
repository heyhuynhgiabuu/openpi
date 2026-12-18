// @vitest-environment jsdom
import { fireEvent, render } from '@solidjs/testing-library'
import { createSignal, flush } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'
import { PermissionPicker } from '../src/components/composer/PermissionPicker'
import type { ConversationPermissionState, PermissionMode } from '../src/lib/permissionTypes'

describe('PermissionPicker', () => {
  const baseState: ConversationPermissionState = {
    conversationId: 1,
    scope: 'local',
    effectiveMode: 'scoped',
    overrideMode: null,
    defaultMode: 'scoped',
  }

  it('renders active mode pill and all 3 honest modes without From settings badge', () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    const { getByRole, getByText, queryByText } = render(() => (
      <PermissionPicker
        open={true}
        state={baseState}
        onToggle={vi.fn()}
        onSelect={onSelect}
        onClose={onClose}
        wrapperRef={vi.fn()}
      />
    ))

    expect(getByText('Local Permissions')).toBeTruthy()
    expect(queryByText('From settings')).toBeNull()
    expect(getByRole('option', { name: /Strict/i })).toBeTruthy()
    expect(getByRole('option', { name: /Scoped/i })).toBeTruthy()
    expect(getByRole('option', { name: /YOLO/i })).toBeTruthy()

    fireEvent.click(getByRole('option', { name: /YOLO/i }))
    expect(onSelect).toHaveBeenCalledWith('yolo')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('shows Remote Permissions heading for remote conversations', () => {
    const { getByText } = render(() => (
      <PermissionPicker
        open={true}
        state={{ ...baseState, scope: 'remote', effectiveMode: 'strict', overrideMode: 'strict' }}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        wrapperRef={vi.fn()}
      />
    ))
    expect(getByText('Remote Permissions')).toBeTruthy()
  })

  it('reactively updates ModeIcon SVG when effectiveMode changes on the same mount (P1-10)', () => {
    const [mode, setMode] = createSignal<PermissionMode>('scoped')
    const { container } = render(() => (
      <PermissionPicker
        open={false}
        state={{ ...baseState, effectiveMode: mode() }}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        wrapperRef={vi.fn()}
      />
    ))
    const pillSvg = () => container.querySelector('.composer-permission-btn svg')?.outerHTML
    const scopedSvg = pillSvg()
    setMode('strict')
    flush()
    const strictSvg = pillSvg()
    setMode('yolo')
    flush()
    const yoloSvg = pillSvg()
    expect(strictSvg).not.toBe(scopedSvg)
    expect(yoloSvg).not.toBe(strictSvg)
  })

  it('renders honest local and remote sandbox footers', () => {
    const { getByText, unmount } = render(() => (
      <PermissionPicker
        open={true}
        state={{
          ...baseState,
          sandbox: { active: true, backend: 'macos-seatbelt', scope: 'filesystem' },
        }}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        wrapperRef={vi.fn()}
      />
    ))
    expect(getByText('Filesystem sandbox active (macOS)')).toBeTruthy()
    unmount()

    const fsNet = render(() => (
      <PermissionPicker
        open={true}
        state={{
          ...baseState,
          sandbox: { active: true, backend: 'macos-seatbelt', scope: 'filesystem-network' },
        }}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        wrapperRef={vi.fn()}
      />
    ))
    expect(fsNet.getByText('FS + network sandbox active (macOS)')).toBeTruthy()
    fsNet.unmount()

    const linuxFs = render(() => (
      <PermissionPicker
        open={true}
        state={{
          ...baseState,
          sandbox: { active: true, backend: 'linux-bwrap', scope: 'filesystem' },
        }}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        wrapperRef={vi.fn()}
      />
    ))
    expect(linuxFs.getByText('Filesystem sandbox active (Linux)')).toBeTruthy()
    linuxFs.unmount()

    const localInactive = render(() => (
      <PermissionPicker
        open={true}
        state={{
          ...baseState,
          sandbox: { active: false, backend: 'none', scope: 'none', reason: 'Linux' },
        }}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        wrapperRef={vi.fn()}
      />
    ))
    expect(localInactive.getByText('Filesystem sandbox inactive')).toBeTruthy()
    localInactive.unmount()

    const remote = render(() => (
      <PermissionPicker
        open={true}
        state={{
          ...baseState,
          scope: 'remote',
          sandbox: { active: false, backend: 'none', scope: 'none', reason: 'Remote SSH' },
        }}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        wrapperRef={vi.fn()}
      />
    ))
    const remoteFooter = remote.getByText('Unsandboxed (SSH remote)')
    expect(remoteFooter).toBeTruthy()
    expect(remoteFooter.getAttribute('title')).toBe('Remote SSH')
  })
})
