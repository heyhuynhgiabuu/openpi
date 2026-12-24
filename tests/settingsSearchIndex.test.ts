import { flush } from 'solid-js'
import { describe, expect, it } from 'vitest'
import { searchSettings } from '../src/components/customizations/settingsSearchIndex'
import {
  resetRuntimeCapabilities,
  setRuntimeCapabilities,
} from '../src/lib/daemon/runtimeCapabilities'

describe('settingsSearchIndex', () => {
  it('returns empty array for blank queries', () => {
    expect(searchSettings('')).toEqual([])
    expect(searchSettings('   ')).toEqual([])
  })

  it('groups matches by tab and ranks title hits first', () => {
    const groups = searchSettings('proxy')
    expect(groups.length).toBeGreaterThan(0)
    expect(groups.some((g) => g.tab === 'remote')).toBe(true)
    const remote = groups.find((g) => g.tab === 'remote')
    expect(remote?.items.some((i) => i.sectionId === 'network-proxy')).toBe(true)
  })

  it('matches runtime Pi settings fields across tokens', () => {
    const groups = searchSettings('compaction')
    expect(groups.some((g) => g.tab === 'runtime')).toBe(true)
  })

  it('finds orchestrator and subagent entries under Models', () => {
    const groups = searchSettings('orchestrator')
    expect(groups[0]?.tab).toBe('models')
    expect(groups[0]?.items[0]?.sectionId).toBe('orchestrator')
  })

  it('maps expanded Appearance settings to exact target section IDs', () => {
    expect(
      searchSettings('contrast')
        .flatMap((g) => g.items)
        .some((i) => i.tab === 'appearance' && i.sectionId === 'appearance')
    ).toBe(true)
    expect(
      searchSettings('font size')
        .flatMap((g) => g.items)
        .some((i) => i.tab === 'appearance' && i.sectionId === 'appearance')
    ).toBe(true)
    expect(
      searchSettings('accent color')
        .flatMap((g) => g.items)
        .some((i) => i.tab === 'appearance' && i.sectionId === 'palette')
    ).toBe(true)
    expect(
      searchSettings('conversation width')
        .flatMap((g) => g.items)
        .some((i) => i.tab === 'appearance' && i.sectionId === 'chat-layout')
    ).toBe(true)
    expect(
      searchSettings('reduce motion')
        .flatMap((g) => g.items)
        .some((i) => i.tab === 'appearance' && i.sectionId === 'accessibility')
    ).toBe(true)
    expect(
      searchSettings('screen reader')
        .flatMap((g) => g.items)
        .some((i) => i.tab === 'appearance' && i.sectionId === 'accessibility')
    ).toBe(true)
    expect(
      searchSettings('floating chat')
        .flatMap((g) => g.items)
        .some((i) => i.tab === 'appearance' && i.sectionId === 'side-panel')
    ).toBe(true)
    expect(
      searchSettings('background color', 'dark')
        .flatMap((g) => g.items)
        .some((i) => i.id.startsWith('appearance-light'))
    ).toBe(false)
    expect(
      searchSettings('background color', 'light')
        .flatMap((g) => g.items)
        .some((i) => i.id.startsWith('appearance-dark'))
    ).toBe(false)
  })

  it('keeps policy preference entries searchable in Web mode', () => {
    setRuntimeCapabilities({ isWebMode: true, controlEnabled: true })
    flush()
    try {
      const items = searchSettings('personal folders').flatMap((g) => g.items)
      expect(items.some((i) => i.tab === 'permissions' && i.id.startsWith('policy-'))).toBe(true)
    } finally {
      resetRuntimeCapabilities()
      flush()
    }
  })
})
