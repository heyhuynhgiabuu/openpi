import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createOpenPiSettingsStore,
  readSettingsSnapshot,
  saveSettings,
} from '../electron/services/settingsStore'

const dirs: string[] = []

function makeEnv() {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-settings-store-'))
  dirs.push(root)
  const agentDir = path.join(root, 'agent')
  const cwd = path.join(root, 'workspace')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(path.join(cwd, '.pi'), { recursive: true })
  return { agentDir, cwd }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('settingsStore', () => {
  it('merges global and trusted project settings, and excludes project settings when untrusted', () => {
    const { agentDir, cwd } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({
        defaultProvider: 'anthropic',
        defaultModel: 'claude-sonnet-4',
        theme: 'dark',
      }),
      'utf-8'
    )
    writeFileSync(
      path.join(cwd, '.pi', 'settings.json'),
      JSON.stringify({ defaultModel: 'claude-opus-4', extensions: ['./local.ts'] }),
      'utf-8'
    )

    const trusted = readSettingsSnapshot({ agentDir, cwd, projectTrusted: true })
    expect(trusted.effective).toMatchObject({
      defaultProvider: 'anthropic',
      defaultModel: 'claude-opus-4',
      theme: 'dark',
      extensions: ['./local.ts'],
    })

    const untrusted = readSettingsSnapshot({ agentDir, cwd, projectTrusted: false })
    expect(untrusted.project).toEqual({})
    expect(untrusted.effective.defaultModel).toBe('claude-sonnet-4')
    expect(untrusted.effective.extensions).toBeUndefined()
  })

  it('deep-merges nested objects while replacing arrays when applying project overrides', () => {
    const { agentDir, cwd } = makeEnv()
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({
        compaction: { enabled: true, reserveTokens: 8192 },
        extensions: ['./global.ts'],
      }),
      'utf-8'
    )
    writeFileSync(
      path.join(cwd, '.pi', 'settings.json'),
      JSON.stringify({
        compaction: { enabled: false },
        extensions: ['./project.ts'],
      }),
      'utf-8'
    )

    const snapshot = readSettingsSnapshot({ agentDir, cwd, projectTrusted: true })
    expect(snapshot.effective).toMatchObject({
      compaction: { enabled: false, reserveTokens: 8192 },
      extensions: ['./project.ts'],
    })
  })

  it('degrades gracefully on missing or malformed settings.json and refuses to clobber it on write', () => {
    const { agentDir, cwd } = makeEnv()
    writeFileSync(path.join(agentDir, 'settings.json'), '{not-json', 'utf-8')
    const store = createOpenPiSettingsStore({ agentDir, cwd, projectTrusted: true })
    expect(store.getGlobalSettings()).toEqual({})
    expect(store.getDefaultProjectTrust()).toBe('ask')
    expect(store.getDefaultProvider()).toBeUndefined()
    expect(() => store.setDefaultProjectTrust('always')).toThrow(/malformed/)

    // A single invalid field preserves other valid keys instead of discarding the whole file.
    writeFileSync(
      path.join(agentDir, 'settings.json'),
      JSON.stringify({ defaultProvider: 'anthropic', defaultProjectTrust: 'bogus', theme: 'nord' }),
      'utf-8'
    )
    expect(store.getDefaultProvider()).toBe('anthropic')
    expect(store.getDefaultProjectTrust()).toBe('ask')
    store.setDefaultProjectTrust('never')
    expect(JSON.parse(readFileSync(path.join(agentDir, 'settings.json'), 'utf-8'))).toMatchObject({
      defaultProvider: 'anthropic',
      defaultProjectTrust: 'never',
      theme: 'nord',
    })
  })

  it('persists defaultProjectTrust and project/global settings atomically and blocks untrusted project writes', () => {
    const { agentDir, cwd } = makeEnv()
    const store = createOpenPiSettingsStore({ agentDir, cwd, projectTrusted: true })
    store.saveSettings('global', { defaultProvider: 'openai', defaultModel: 'gpt-5' })
    store.setDefaultProjectTrust('always')
    expect(store.getDefaultProjectTrust()).toBe('always')
    expect(store.getDefaultProvider()).toBe('openai')

    store.saveSettings('project', { defaultModel: 'gpt-5-mini' })
    expect(store.getDefaultModel()).toBe('gpt-5-mini')
    expect(JSON.parse(readFileSync(path.join(cwd, '.pi', 'settings.json'), 'utf-8'))).toEqual({
      defaultModel: 'gpt-5-mini',
    })

    const untrustedStore = createOpenPiSettingsStore({ agentDir, cwd, projectTrusted: false })
    expect(() => untrustedStore.saveSettings('project', { defaultModel: 'x' })).toThrow(
      /untrusted workspace/
    )

    expect(() =>
      saveSettings({ agentDir, cwd: null, scope: 'project', settings: { defaultModel: 'x' } })
    ).toThrow(/without an active workspace/)
  })
})
