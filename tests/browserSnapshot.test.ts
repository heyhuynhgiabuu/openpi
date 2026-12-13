import { describe, expect, it } from 'vitest'

import {
  buildSnapshot,
  SNAPSHOT_FENCE,
  SNAPSHOT_MAX_CHARS,
} from '../electron/services/browser/snapshot'

const FIXTURE = {
  nodes: [
    { nodeId: '1', backendDOMNodeId: 100, role: { value: 'RootWebArea' }, name: { value: 'Demo' } },
    { nodeId: '2', backendDOMNodeId: 101, role: { value: 'heading' }, name: { value: 'Welcome' } },
    { nodeId: '3', backendDOMNodeId: 102, role: { value: 'link' }, name: { value: 'Go' } },
    { nodeId: '4', backendDOMNodeId: 103, role: { value: 'textbox' }, name: { value: 'Search' } },
    {
      nodeId: '5',
      ignored: true,
      backendDOMNodeId: 104,
      role: { value: 'button' },
      name: { value: 'Hidden' },
    },
    { nodeId: '6', role: { value: 'generic' } },
    { nodeId: '7', backendDOMNodeId: 105, role: { value: 'button' } },
  ],
}

describe('buildSnapshot', () => {
  it('tags actionable/named nodes with uids and maps them to backendDOMNodeId', () => {
    const built = buildSnapshot(FIXTURE, 'http://x/', 'T')
    expect(built.text).toContain('[uid=1]')
    expect(built.uids.size).toBeGreaterThan(0)
    expect(built.uids.get(1)).toBe(100)
    // button without name still actionable → tagged
    expect(built.text).toContain('button')
    expect(built.truncated).toBe(false)
  })

  it('skips ignored nodes and namesless non-interactive nodes', () => {
    const built = buildSnapshot(FIXTURE, 'http://x/', 'T')
    expect(built.text).not.toContain('Hidden')
    // node 6: no name, generic role, no backend id → dropped
    expect(built.text.split('\n').filter((l) => l.includes('generic'))).toEqual([])
  })

  it('fences output as untrusted and includes page identity', () => {
    const built = buildSnapshot(FIXTURE, 'http://x/path', 'Title')
    expect(built.text.startsWith(SNAPSHOT_FENCE)).toBe(true)
    expect(built.text).toContain('http://x/path')
    expect(built.text).toContain('Title')
  })

  it('caps output at SNAPSHOT_MAX_CHARS with a truncation note', () => {
    const nodes = Array.from({ length: 4000 }, (_, i) => ({
      nodeId: String(i),
      backendDOMNodeId: 1000 + i,
      role: { value: 'link' },
      name: { value: `Link number ${i} with a fairly long descriptive name text` },
    }))
    const built = buildSnapshot({ nodes }, 'http://x/', 'T')
    expect(built.text.length).toBeLessThanOrEqual(SNAPSHOT_MAX_CHARS + 200)
    expect(built.truncated).toBe(true)
    expect(built.text).toContain('truncated')
  })

  it('handles malformed input without throwing', () => {
    const built = buildSnapshot({ garbage: true }, 'http://x/', 'T')
    expect(built.uids.size).toBe(0)
    expect(built.text).toContain('http://x/')
    const empty = buildSnapshot(undefined, 'http://x/', 'T')
    expect(empty.uids.size).toBe(0)
  })
})
