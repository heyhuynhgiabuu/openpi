// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Welcome } from '../src/components/Welcome'

describe('Welcome', () => {
  afterEach(() => cleanup())

  const renderWelcome = (onOpenSshWorkspace?: () => void) =>
    render(() => (
      <Welcome
        appName="OpenPi"
        appVersionLabel="v1.0.0"
        error={null}
        onOpen={() => {}}
        onOpenSshWorkspace={onOpenSshWorkspace}
      />
    ))

  it('renders Open workspace and Connect via SSH, with no onboarding steps', () => {
    const onOpenSshWorkspace = vi.fn()
    renderWelcome(onOpenSshWorkspace)

    expect(screen.getByText('Open workspace')).toBeTruthy()
    expect(screen.queryByText('Getting started:', { exact: false })).toBeNull()
    expect(screen.queryByText('Pi repo')).toBeNull()

    fireEvent.click(screen.getByText('Connect via SSH'))
    expect(onOpenSshWorkspace).toHaveBeenCalledTimes(1)
  })

  it('omits the SSH link when no handler is provided', () => {
    renderWelcome()
    expect(screen.queryByText('Connect via SSH')).toBeNull()
    expect(screen.getByText('Open workspace')).toBeTruthy()
  })
})
