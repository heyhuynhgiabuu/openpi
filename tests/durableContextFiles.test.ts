import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { discoverContextFiles, discoverMemoryFiles } from '../electron/pi/durable/contextFiles'
import { formatMemorySection } from '../electron/pi/durable/sections'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { openTestMultiHarness } from './helpers/openTestMultiHarness'

const dirs: string[] = []

function makeTree(): { root: string; agentDir: string; parent: string; workspace: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-ctx-files-'))
  dirs.push(root)
  const agentDir = path.join(root, 'agent')
  const parent = path.join(root, 'org')
  const workspace = path.join(parent, 'repo')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  return { root, agentDir, parent, workspace }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('discoverContextFiles', () => {
  it('loads global AGENTS.md and falls back to CLAUDE.md when AGENTS.md is absent', () => {
    const { agentDir, workspace } = makeTree()
    writeFileSync(path.join(agentDir, 'CLAUDE.md'), 'global claude instructions')
    const found = discoverContextFiles({ userAgentDir: agentDir, workspacePath: workspace })
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ scope: 'global', content: 'global claude instructions' })

    writeFileSync(path.join(agentDir, 'AGENTS.md'), 'global agents instructions')
    const preferred = discoverContextFiles({ userAgentDir: agentDir, workspacePath: workspace })
    expect(preferred).toHaveLength(1)
    expect(preferred[0]).toMatchObject({ scope: 'global', content: 'global agents instructions' })
  })

  it('blocks project and ancestor context files when workspace is untrusted', () => {
    const { agentDir, parent, workspace } = makeTree()
    writeFileSync(path.join(agentDir, 'AGENTS.md'), 'global rule')
    writeFileSync(path.join(parent, 'AGENTS.md'), 'org rule')
    writeFileSync(path.join(workspace, 'AGENTS.md'), 'repo rule')

    const untrusted = discoverContextFiles({
      userAgentDir: agentDir,
      workspacePath: workspace,
      projectTrusted: false,
    })
    expect(untrusted.map((f) => f.content)).toEqual(['global rule'])

    const trusted = discoverContextFiles({
      userAgentDir: agentDir,
      workspacePath: workspace,
      projectTrusted: true,
    })
    expect(trusted.map((f) => f.content)).toEqual(['global rule', 'org rule', 'repo rule'])
  })

  it('injects discovered context files into the durable harness system prompt', async () => {
    const { agentDir, workspace } = makeTree()
    writeFileSync(path.join(workspace, 'AGENTS.md'), 'ALWAYS_USE_ZOD_AT_BOUNDARIES')

    let seenContext = ''
    const faux = fauxProvider()
    faux.setResponses([
      (context) => {
        seenContext = JSON.stringify(context)
        return fauxAssistantMessage([fauxText('acknowledged')], { stopReason: 'stop' as const })
      },
    ])
    const { harness, conversationId } = await openTestMultiHarness({
      storage: new MemoryStorage(),
      model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
      cwd: workspace,
      registerProviders: (models) => models.setProvider(faux.provider),
      userAgentDir: agentDir,
      isWorkspaceTrusted: () => true,
      codemode: false,
    })
    try {
      const result = await harness.prompt(conversationId, 'hello')
      expect(result.status).toBe('done')
      expect(seenContext).toContain('ALWAYS_USE_ZOD_AT_BOUNDARIES')
    } finally {
      await harness.close()
    }
  })

  it('loads curated global and trusted project MEMORY.md as a bounded index with provenance', () => {
    const { agentDir, workspace } = makeTree()
    writeFileSync(path.join(agentDir, 'MEMORY.md'), 'global memory note')
    mkdirSync(path.join(workspace, '.pi'), { recursive: true })
    writeFileSync(
      path.join(workspace, '.pi', 'MEMORY.md'),
      Array.from({ length: 15 }, (_, i) => `line-${i + 1}`).join('\n')
    )

    const untrusted = discoverMemoryFiles({
      userAgentDir: agentDir,
      workspacePath: workspace,
      projectTrusted: false,
    })
    expect(untrusted.map((m) => m.scope)).toEqual(['global'])

    const trusted = discoverMemoryFiles({
      userAgentDir: agentDir,
      workspacePath: workspace,
      projectTrusted: true,
      maxLines: 5,
    })
    expect(trusted).toHaveLength(2)
    expect(trusted[1]?.scope).toBe('project')
    expect(trusted[1]?.truncated).toBe(true)
    expect(trusted[1]?.content).toContain('line-5')
    expect(trusted[1]?.content).not.toContain('line-6')
    expect(trusted[1]?.content).toContain('truncated MEMORY.md')

    const rendered = formatMemorySection(trusted)
    expect(rendered).toContain('# Curated Memory')
    expect(rendered).toContain('explicit user approval')
    expect(rendered).toContain('(project)')
  })

  it('truncates multi-byte UTF-8 MEMORY.md on codepoint boundaries with zero U+FFFD and enforces 12 KiB cap', () => {
    const { agentDir, workspace } = makeTree()
    // 4-byte emoji + 3-byte Vietnamese chars that would split mid-sequence on naive Buffer.subarray.
    const multiByte = '🚀 Tiếng Việt bảo mật — '.repeat(800)
    writeFileSync(path.join(agentDir, 'MEMORY.md'), multiByte, 'utf8')
    mkdirSync(path.join(workspace, '.pi'), { recursive: true })
    writeFileSync(path.join(workspace, '.pi', 'MEMORY.md'), '🔥 Dự án — '.repeat(2000), 'utf8')

    const files = discoverMemoryFiles({
      userAgentDir: agentDir,
      workspacePath: workspace,
      projectTrusted: true,
      maxBytes: 15_000,
    })
    expect(files.length).toBeGreaterThanOrEqual(1)
    let totalBytes = 0
    for (const file of files) {
      expect(file.content).not.toContain('\uFFFD')
      totalBytes += Buffer.byteLength(file.content, 'utf8')
    }
    expect(totalBytes).toBeLessThanOrEqual(12 * 1024 + 512)
  })

  it('compresses heading-structured MEMORY.md > 4 KiB into a compact heading index, ignores fenced # comments, and keeps <= 4 KiB inline', () => {
    const { agentDir, workspace } = makeTree()
    const small = '## Small\n\n- keep inline verbatim\n'
    writeFileSync(path.join(agentDir, 'MEMORY.md'), small, 'utf8')

    mkdirSync(path.join(workspace, '.pi'), { recursive: true })
    const fencedBlock = '```bash\n# NOT_A_HEADING_COMMENT\necho hi\n```'
    const tildeBlock = '~~~sh\n# NOT_A_TILDE_HEADING\necho tilde\n~~~'
    const quadFenceBlock = '````md\n```bash\necho nested\n```\n# NOT_A_NESTED_HEADING\n````'
    const bigSections = [
      `## Section 1\n\n${fencedBlock}\n${tildeBlock}\n${quadFenceBlock}\n- bullet one\n- bullet two\n- bullet three\n- bullet four`,
      ...Array.from({ length: 5 }, (_, s) => {
        const bullets = Array.from(
          { length: 6 },
          (__, b) => `- [note ${s + 2}-${b}] 🚀 Tiếng Việt chi tiết ${'x'.repeat(120)}`
        ).join('\n')
        return `## Section ${s + 2}\n\n${bullets}`
      }),
    ].join('\n\n')
    expect(Buffer.byteLength(bigSections, 'utf8')).toBeGreaterThan(4096)
    writeFileSync(path.join(workspace, '.pi', 'MEMORY.md'), bigSections, 'utf8')

    const files = discoverMemoryFiles({
      userAgentDir: agentDir,
      workspacePath: workspace,
      projectTrusted: true,
    })
    expect(files).toHaveLength(2)
    expect(files[0]?.truncated).toBe(false)
    expect(files[0]?.content).toBe(small.trim())

    const indexed = files[1]
    expect(indexed?.truncated).toBe(true)
    expect(indexed?.content).toContain('## Section 1')
    expect(indexed?.content).not.toContain('# NOT_A_HEADING_COMMENT')
    expect(indexed?.content).not.toContain('# NOT_A_TILDE_HEADING')
    expect(indexed?.content).not.toContain('# NOT_A_NESTED_HEADING')
    expect(indexed?.content).toContain('(+3 more)')
    expect(indexed?.content).toContain('indexed MEMORY.md')
    expect(indexed?.content).not.toContain('\uFFFD')
    expect(Buffer.byteLength(indexed?.content ?? '', 'utf8')).toBeLessThanOrEqual(4096)
  })
})
