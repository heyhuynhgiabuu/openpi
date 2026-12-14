import { describe, expect, it } from 'vitest'
import { DEFAULT_OVERVIEW_SECTIONS, parseSavedOverviewSections } from '../src/lib/overviewSections'
import { deriveOverviewSessionSummary } from '../src/lib/overviewSessionSummary'
import type { Message, ToolCard } from '../src/types/session'

function userMsg(id: string, text: string): Message {
  return { id, role: 'user', text, toolCards: [], timestamp: 1 }
}

function assistantMsg(id: string, text: string, toolCards: ToolCard[] = []): Message {
  return { id, role: 'assistant', text, toolCards, timestamp: 2 }
}

function toolCard(
  toolName: string,
  args: Record<string, unknown>,
  overrides: Partial<ToolCard> = {}
): ToolCard {
  return {
    toolCallId: `call-${toolName}-${String(args.path ?? args.file_path ?? 'x')}`,
    toolName,
    output: '',
    isError: false,
    args,
    streaming: false,
    ...overrides,
  }
}

describe('deriveOverviewSessionSummary', () => {
  const cwd = '/Users/dev/openpi'

  it('resolves an SSH workspace root to its remote folder, so paths open', () => {
    // The stored root is the encoded key; the tool reports absolute remote paths.
    const sshRoot = 'ssh://prod-box/%2Fhome%2Fu%2Fproj'
    const messages: Message[] = [
      assistantMsg('a1', 'Created files', [
        toolCard('write', { path: '/home/u/proj/docs/report.md' }),
        toolCard('write', { path: '/home/u/other/note.md' }),
      ]),
    ]

    const summary = deriveOverviewSessionSummary(messages, sshRoot)

    expect(summary.artifacts.map((a) => ({ p: a.displayPath, ws: a.workspacePath }))).toEqual([
      { p: '/home/u/other/note.md', ws: null },
      { p: 'docs/report.md', ws: 'docs/report.md' },
    ])
  })

  it('derives artifacts and modified files with cwd normalization, pdf exclusion, and most-recent-first dedup', () => {
    const messages: Message[] = [
      assistantMsg('a1', 'Created files', [
        toolCard('write', { path: '/Users/dev/openpi/src/app.ts' }),
        toolCard('write', { path: 'docs/report.html' }),
        toolCard('write', { path: '.pi/artifacts/plan.md' }),
        toolCard('write', { path: '.pi/artifacts/trace.jsonl' }),
        toolCard('write', { path: '.pi/artifacts/tasks/sessions/s1.md' }),
        toolCard('write', { path: 'docs/manual.pdf' }),
        toolCard('edit', { file_path: 'src/app.ts' }),
        toolCard('write', { path: '/tmp/outside.html' }),
        toolCard('edit', { path: 'src/broken.ts' }, { isError: true }),
      ]),
    ]

    const summary = deriveOverviewSessionSummary(messages, cwd)

    // Artifacts: outside.html (latest), plan.md, report.html; excludes .pdf, .jsonl, tasks/sessions/, error cards
    expect(
      summary.artifacts.map((a) => ({ path: a.displayPath, ws: a.workspacePath, kind: a.kind }))
    ).toEqual([
      { path: '/tmp/outside.html', ws: null, kind: 'html' },
      { path: '.pi/artifacts/plan.md', ws: '.pi/artifacts/plan.md', kind: 'markdown' },
      { path: 'docs/report.html', ws: 'docs/report.html', kind: 'html' },
    ])

    // Modified Files: excludes .pi/artifacts/ and error cards; src/app.ts deduped with latest 'edit'
    expect(
      summary.modifiedFiles.map((f) => ({
        path: f.displayPath,
        ws: f.workspacePath,
        action: f.action,
      }))
    ).toEqual([
      { path: '/tmp/outside.html', ws: null, action: 'write' },
      { path: 'src/app.ts', ws: 'src/app.ts', action: 'edit' },
      { path: 'docs/manual.pdf', ws: 'docs/manual.pdf', action: 'write' },
      { path: 'docs/report.html', ws: 'docs/report.html', action: 'write' },
    ])
  })

  it('extracts uploads and skills from prompt blocks and SKILL.md read tool calls', () => {
    const messages: Message[] = [
      userMsg(
        'u1',
        [
          '<skill name="typescript-guardrails" location="/Users/dev/.agents/skills/typescript-guardrails/SKILL.md">',
          'body',
          '</skill>',
          '<file path="src/lib/ipc.ts">',
          'export const x = 1',
          '</file>',
          '<file path="../outside.txt">',
          'nope',
          '</file>',
          'Please check this.',
        ].join('\n')
      ),
      assistantMsg('a1', 'Reading local skill', [
        toolCard('read', { path: '/Users/dev/openpi/.pi/skills/my-skill/SKILL.md' }),
        toolCard('read', { path: '~/.pi/agent/skills/typescript-guardrails/SKILL.md' }),
      ]),
    ]

    const summary = deriveOverviewSessionSummary(messages, cwd)

    expect(summary.uploads).toEqual([
      {
        key: '../outside.txt',
        name: 'outside.txt',
        displayPath: '../outside.txt',
        workspacePath: null,
      },
      {
        key: 'src/lib/ipc.ts',
        name: 'ipc.ts',
        displayPath: 'src/lib/ipc.ts',
        workspacePath: 'src/lib/ipc.ts',
      },
    ])

    expect(summary.skillsUsed).toEqual([
      {
        name: 'typescript-guardrails',
        location: '~/.pi/agent/skills/typescript-guardrails/SKILL.md',
        workspacePath: null,
      },
      {
        name: 'my-skill',
        location: '.pi/skills/my-skill/SKILL.md',
        workspacePath: '.pi/skills/my-skill/SKILL.md',
      },
    ])
  })

  it('extracts external links while skipping code fences, file/skill blocks, localhost, and trailing punctuation', () => {
    const messages: Message[] = [
      userMsg(
        'u1',
        [
          '<file path="a.ts">https://ignored-in-file.example/a</file>',
          '<skill name="s">https://ignored-in-skill.example/b</skill>',
          'See (https://docs.example.com/guide_(v2)). Also http://localhost:3000/dev and http://127.0.0.1:8080/api and http://box.local/test.',
        ].join('\n')
      ),
      assistantMsg(
        'a1',
        [
          'Check https://github.com/heyhuynhgiabuu/openpi/pull/204,',
          '```ts',
          'const url = "https://ignored-in-fence.example/code"',
          '```',
          'and https://pi.dev/docs!',
        ].join('\n'),
        [
          toolCard(
            'bash',
            { command: 'echo hi' },
            { output: 'https://ignored-in-tool-output.example/' }
          ),
        ]
      ),
    ]

    const summary = deriveOverviewSessionSummary(messages, cwd)
    expect(summary.links.map((l) => l.url)).toEqual([
      'https://pi.dev/docs',
      'https://github.com/heyhuynhgiabuu/openpi/pull/204',
      'https://docs.example.com/guide_(v2)',
    ])
  })

  it('ignores nested example tags inside file bodies and fenced blocks, and handles tilde/longer fences and many blocks', () => {
    const manyFiles = Array.from(
      { length: 200 },
      (_, i) => `<file path="src/f${i}.ts">\nconst x = ${i}\n</file>`
    ).join('\n')

    const messages: Message[] = [
      userMsg(
        'u1',
        [
          '<file path="docs/guide.md">',
          '<file path="nested-example.ts">',
          '<skill name="nested-skill">',
          'https://ignored-nested.example/x',
          '</file>',
          '```md',
          '<file path="fenced-example.ts">',
          '<skill name="fenced-skill">',
          '```',
          '~~~ts',
          'const a = "https://ignored-tilde.example/a"',
          '~~~',
          '````md',
          '```',
          'https://ignored-inner-fence.example/b',
          '```',
          '````',
          manyFiles,
          'Real link: https://openpi.dev/guide',
        ].join('\n')
      ),
    ]

    const summary = deriveOverviewSessionSummary(messages, cwd)
    expect(summary.uploads.length).toBe(201)
    expect(summary.uploads.some((u) => u.displayPath === 'nested-example.ts')).toBe(false)
    expect(summary.uploads.some((u) => u.displayPath === 'fenced-example.ts')).toBe(false)
    expect(summary.skillsUsed).toEqual([])
    expect(summary.links.map((l) => l.url)).toEqual(['https://openpi.dev/guide'])
  })
})

describe('parseSavedOverviewSections', () => {
  it('defaults new session section keys to true when loading legacy 7-key stored prefs', () => {
    const legacy = JSON.stringify({
      review: true,
      files: false,
      changes: true,
      history: true,
      terminal: false,
      sideQuestion: true,
      subagents: true,
    })
    const parsed = parseSavedOverviewSections(legacy)
    expect(parsed).toEqual({
      ...DEFAULT_OVERVIEW_SECTIONS,
      files: false,
      terminal: false,
    })
    // Keys absent from stored prefs — including the newer Browser entry — stay visible.
    expect(parsed.browser).toBe(true)
  })
})
