import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppearancePaletteSection } from '../src/components/customizations/AppearancePaletteSection'
import { DEFAULT_APPEARANCE_PREFERENCES } from '../src/lib/appearancePreferences'

afterEach(() => {
  cleanup()
})

describe('AppearancePaletteSection', () => {
  it('does not commit fallback hex when focusing and blurring without editing', async () => {
    const onSaveColor = vi.fn()
    render(() => (
      <AppearancePaletteSection
        prefs={DEFAULT_APPEARANCE_PREFERENCES}
        themeItems={[]}
        activeThemeName={null}
        savedKey={null}
        onSaveColor={onSaveColor}
        onSelectPreset={vi.fn()}
      />
    ))
    await flush()

    const bgInput = screen.getByLabelText('Background hex')
    fireEvent.focus(bgInput)
    fireEvent.blur(bgInput)
    fireEvent.keyDown(bgInput, { key: 'Enter' })
    expect(onSaveColor).not.toHaveBeenCalled()

    fireEvent.input(bgInput, { target: { value: '#101218' } })
    fireEvent.blur(bgInput)
    expect(onSaveColor).toHaveBeenCalledWith('darkBg', '#101218')
  })

  it('ignores duplicate hex edits matching the currently saved value', async () => {
    const onSaveColor = vi.fn()
    render(() => (
      <AppearancePaletteSection
        prefs={{ ...DEFAULT_APPEARANCE_PREFERENCES, darkBg: '#101218' }}
        themeItems={[]}
        activeThemeName={null}
        savedKey={null}
        onSaveColor={onSaveColor}
        onSelectPreset={vi.fn()}
      />
    ))
    await flush()

    const bgInput = screen.getByLabelText('Background hex')
    fireEvent.input(bgInput, { target: { value: '#101218' } })
    fireEvent.blur(bgInput)
    expect(onSaveColor).not.toHaveBeenCalled()
  })
})
