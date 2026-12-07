import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { discoverCustomizations } from '../electron/services/customizations'
import { customizationsInventorySchema } from '../src/lib/ipc'

const dirs: string[] = []

function makeFixture(): { cwd: string; agentDir: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-durable-ext-'))
  dirs.push(root)
  const cwd = path.join(root, 'workspace')
  const agentDir = path.join(root, 'agent')
  mkdirSync(path.join(cwd, '.pi', 'extensions'), { recursive: true })
  mkdirSync(path.join(agentDir, 'extensions'), { recursive: true })

  writeFileSync(
    path.join(agentDir, 'extensions', 'tool-gate.ts'),
    "export default function (pi) { pi.on('tool_call', () => ({ block: true })) }\n",
    'utf-8'
  )
  writeFileSync(
    path.join(agentDir, 'extensions', 'provider-only.ts'),
    "export default function (pi) { pi.registerProvider('custom', { baseUrl: 'https://x' }) }\n",
    'utf-8'
  )
  writeFileSync(
    path.join(agentDir, 'extensions', 'mixed-provider.ts'),
    "export default function (pi) { pi.registerProvider('m', {}); pi.on('tool_call', () => {}) }\n",
    'utf-8'
  )
  writeFileSync(
    path.join(cwd, '.pi', 'extensions', 'project-provider.ts'),
    "export default function (pi) { pi.registerProvider('proj', {}) }\n",
    'utf-8'
  )
  return { cwd, agentDir }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('customizations durable extension compatibility (#91)', () => {
  it('leaves extensions unmarked on the SDK runtime', async () => {
    const { cwd, agentDir } = makeFixture()
    const inventory = customizationsInventorySchema.parse(
      await discoverCustomizations({ cwd, agentDir, workspaceTrusted: true, runtime: 'sdk' })
    )
    expect(inventory.runtime).toBe('sdk')
    const gate = inventory.items.find((item) => item.name === 'tool-gate')
    expect(gate?.enabled).toBe(true)
    expect(gate?.durableStatus).toBeUndefined()
    expect(gate?.warning).toBeUndefined()
  })

  it('surfaces per-extension durable status and warnings when durable is active', async () => {
    const { cwd, agentDir } = makeFixture()
    const inventory = customizationsInventorySchema.parse(
      await discoverCustomizations({ cwd, agentDir, workspaceTrusted: true, runtime: 'durable' })
    )
    expect(inventory.runtime).toBe('durable')

    const gate = inventory.items.find((item) => item.name === 'tool-gate')
    expect(gate?.enabled).toBe(false)
    expect(gate?.durableStatus).toBe('inactive')
    expect(gate?.warning).toContain('tool_call')
    expect(gate?.warning).toContain('pre-apply review gate is separate and unaffected')

    const providerOnly = inventory.items.find((item) => item.name === 'provider-only')
    expect(providerOnly?.enabled).toBe(true)
    expect(providerOnly?.durableStatus).toBe('active')
    expect(providerOnly?.warning).toBeUndefined()

    const mixed = inventory.items.find((item) => item.name === 'mixed-provider')
    expect(mixed?.enabled).toBe(true)
    expect(mixed?.durableStatus).toBe('partial')
    expect(mixed?.warning).toContain('tool_call')

    const projectExt = inventory.items.find((item) => item.name === 'project-provider')
    expect(projectExt?.enabled).toBe(false)
    expect(projectExt?.durableStatus).toBe('inactive')
    expect(projectExt?.warning).toContain('project-local extensions are not loaded')
  })
})
