import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  parseFrontmatter,
  parseFrontmatterBoolean,
  parseFrontmatterList,
} from '../electron/pi/durable/frontmatter'
import { scanDurableResources } from '../electron/pi/durable/resourceScanner'

const dirs: string[] = []

function makeTree() {
  const root = mkdtempSync(path.join(tmpdir(), 'openpi-res-scan-'))
  dirs.push(root)
  const home = path.join(root, 'home')
  const agentDir = path.join(home, '.pi', 'agent')
  const workspace = path.join(root, 'repo', 'packages', 'app')
  mkdirSync(path.join(root, 'repo', '.git'), { recursive: true })
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  return { root, home, agentDir, workspace }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('frontmatter helpers', () => {
  it('parses frontmatter fields, booleans, and lists', () => {
    const parsed = parseFrontmatter(
      '---\r\nname: "demo"\r\ndisable-model-invocation: true\r\ntools: [read, "write"]\r\n---\r\n\r\nBody text\r\n'
    )
    expect(parsed.fields.name).toBe('demo')
    expect(parseFrontmatterBoolean(parsed.fields['disable-model-invocation'])).toBe(true)
    expect(parseFrontmatterList(parsed.fields.tools)).toEqual(['read', 'write'])
    expect(parsed.body).toBe('Body text')
  })

  it('preserves interior quotes, strips unquoted YAML comments, and ignores body triple dashes', () => {
    const parsed = parseFrontmatter(
      '---\ndescription: Say "hello"\ndisable-model-invocation: true # explicit use only\nlabel: "C# guide" # quoted hash\n---\n\nBody\n---\nMore body\n'
    )
    expect(parsed.fields.description).toBe('Say "hello"')
    expect(parseFrontmatterBoolean(parsed.fields['disable-model-invocation'])).toBe(true)
    expect(parsed.fields.label).toBe('C# guide')
    expect(parsed.body).toBe('Body\n---\nMore body')
  })
})

describe('scanDurableResources', () => {
  it('discovers skills from user, ancestor .agents/skills, and project .pi/skills with precedence', () => {
    const { root, home, agentDir, workspace } = makeTree()
    mkdirSync(path.join(home, '.agents', 'skills', 'home-skill'), { recursive: true })
    writeFileSync(
      path.join(home, '.agents', 'skills', 'home-skill', 'SKILL.md'),
      '---\ndescription: From home\n---\nHome body\n'
    )
    mkdirSync(path.join(agentDir, 'skills', 'shared'), { recursive: true })
    writeFileSync(
      path.join(agentDir, 'skills', 'shared', 'SKILL.md'),
      '---\nname: shared\ndescription: User shared\n---\nUser version\n'
    )
    mkdirSync(path.join(root, 'repo', '.agents', 'skills', 'ancestor-skill'), { recursive: true })
    writeFileSync(
      path.join(root, 'repo', '.agents', 'skills', 'ancestor-skill', 'SKILL.md'),
      '---\ndescription: Ancestor\ndisable-model-invocation: true\n---\nAncestor body\n'
    )
    mkdirSync(path.join(workspace, '.pi', 'skills', 'shared'), { recursive: true })
    writeFileSync(
      path.join(workspace, '.pi', 'skills', 'shared', 'SKILL.md'),
      '---\nname: shared\ndescription: Project shared\n---\nProject version\n'
    )

    const result = scanDurableResources({
      userAgentDir: agentDir,
      workspacePath: workspace,
      homeDir: home,
    })

    expect(result.skills.map((s) => s.name).sort()).toEqual([
      'ancestor-skill',
      'home-skill',
      'shared',
    ])
    const shared = result.skills.find((s) => s.name === 'shared')
    expect(shared?.scope).toBe('project')
    expect(shared?.body).toBe('Project version')
    expect(result.skills.find((s) => s.name === 'ancestor-skill')?.slashOnly).toBe(true)
    expect(
      result.diagnostics.some((d) => d.type === 'warning' && d.message.includes('shared'))
    ).toBe(true)
  })

  it('discovers prompts with argument-hint and themes with malformed JSON warnings', () => {
    const { home, agentDir, workspace } = makeTree()
    mkdirSync(path.join(agentDir, 'prompts'), { recursive: true })
    writeFileSync(
      path.join(agentDir, 'prompts', 'review.md'),
      '---\ndescription: Review PR\nargument-hint: <pr-number>\n---\nInspect $1\n'
    )
    mkdirSync(path.join(workspace, '.pi', 'themes'), { recursive: true })
    writeFileSync(
      path.join(workspace, '.pi', 'themes', 'ocean.json'),
      JSON.stringify({ name: 'Ocean Dark' })
    )
    writeFileSync(path.join(workspace, '.pi', 'themes', 'broken.json'), '{not-json')
    writeFileSync(path.join(workspace, '.pi', 'themes', 'array.json'), '[]')

    const result = scanDurableResources({
      userAgentDir: agentDir,
      workspacePath: workspace,
      homeDir: home,
    })

    expect(result.prompts).toHaveLength(1)
    expect(result.prompts[0]).toMatchObject({
      name: 'review',
      description: 'Review PR',
      argumentHint: '<pr-number>',
      body: 'Inspect $1',
    })
    expect(result.themes).toHaveLength(1)
    expect(result.themes[0]?.name).toBe('Ocean Dark')
    expect(
      result.diagnostics.some((d) => d.type === 'warning' && d.message.includes('broken.json'))
    ).toBe(true)
    expect(
      result.diagnostics.some((d) => d.type === 'warning' && d.message.includes('array.json'))
    ).toBe(true)
  })

  it('keeps project skill precedence when home .agents/skills symlinks to the project skill', () => {
    const { home, agentDir, workspace } = makeTree()
    const projectSkillDir = path.join(workspace, '.pi', 'skills', 'shared')
    mkdirSync(projectSkillDir, { recursive: true })
    writeFileSync(
      path.join(projectSkillDir, 'SKILL.md'),
      '---\nname: shared\ndescription: Project\n---\nProject body\n'
    )
    mkdirSync(path.join(agentDir, 'skills', 'shared'), { recursive: true })
    writeFileSync(
      path.join(agentDir, 'skills', 'shared', 'SKILL.md'),
      '---\nname: shared\ndescription: User\n---\nUser body\n'
    )
    mkdirSync(path.join(home, '.agents', 'skills'), { recursive: true })
    symlinkSync(projectSkillDir, path.join(home, '.agents', 'skills', 'shared'), 'dir')

    const result = scanDurableResources({
      userAgentDir: agentDir,
      workspacePath: workspace,
      homeDir: home,
    })
    const shared = result.skills.find((s) => s.name === 'shared')
    expect(shared?.scope).toBe('project')
    expect(shared?.body).toBe('Project body')
  })
})
