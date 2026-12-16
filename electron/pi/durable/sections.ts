import type { Context } from '@earendil-works/chord/context'
import { defineExtension, section } from '@earendil-works/pi-durable'
import type {
  DocumentReader,
  Extension,
  PromptSection,
  ToolRegistration,
} from '@earendil-works/pi-durable'
import { expandPromptTemplateText } from '../../../src/lib/sessionPrompt'
import type { DurableCustomizations } from './customizations'
import { ConversationPolicyDoc } from './policyDoc'

/**
 * Phase 8.2a: customizations parity for the durable runtime.
 *
 * A prompt template's *body* must not enter the model context: it carries `$1`/`$ARGUMENTS`
 * placeholders that only make sense at invocation time. The section therefore advertises the
 * catalog (name + description, like Pi's slash-command list), and `expandInput()` expands the
 * body with the user's arguments when they actually send `/name args`.
 * Themes stay renderer-owned (presentation only).
 */

const MAX_SKILL_DESCRIPTION_CHARS = 240
const MAX_SKILLS_INDEX_CHARS = 16 * 1024

/** Compact skill index (name, concise description, optional file path) — never dumps full `skill.body`. */
export function formatSkillsIndex(
  all: DurableCustomizations['skills'],
  includeFilePaths = true
): string | undefined {
  // `disableModelInvocation` skills are offered only by `/skill:name`, never in the prompt.
  const skills = all.filter((skill) => !skill.slashOnly)
  if (skills.length === 0) return undefined
  const header = includeFilePaths
    ? 'Available skills — read the listed SKILL.md file on demand when its description matches the task:\n\n'
    : 'Available user skills — the user can expand any of these into the conversation via `/skill:<name>`:\n\n'
  const lines: string[] = []
  let total = header.length
  for (const skill of skills) {
    const rawDesc = skill.description.replace(/\s+/g, ' ').trim()
    const desc =
      rawDesc.length > MAX_SKILL_DESCRIPTION_CHARS
        ? `${rawDesc.slice(0, MAX_SKILL_DESCRIPTION_CHARS - 1)}…`
        : rawDesc
    const summary = desc ? `: ${desc}` : ''
    const location = includeFilePaths ? ` (file: \`${skill.filePath}\`)` : ''
    const line = `- **${skill.name}**${summary}${location}`
    if (total + line.length + 1 > MAX_SKILLS_INDEX_CHARS) {
      lines.push('- *(additional skills omitted to stay within prompt budget)*')
      break
    }
    lines.push(line)
    total += line.length + 1
  }
  return `${header}${lines.join('\n')}`
}

/** Render the model-invocable skills as one compact index section; `undefined` when there are none. */
export function skillsSection(all: DurableCustomizations['skills']): PromptSection {
  return section('skills', () => formatSkillsIndex(all))
}

/** Advertise the prompt templates; bodies are expanded on invocation, never offered as context. */
export function promptsSection(prompts: DurableCustomizations['prompts']): PromptSection {
  return section('prompts', () => {
    if (prompts.length === 0) return undefined
    const lines = prompts.map((prompt) => {
      const hint = prompt.argumentHint ? ` ${prompt.argumentHint}` : ''
      const description = prompt.description ? ` — ${prompt.description}` : ''
      return `- /${prompt.name}${hint}${description}`
    })
    return `The user can invoke these prompt templates by name:\n\n${lines.join('\n')}`
  })
}

/** Render discovered `AGENTS.md` / `CLAUDE.md` context files into a durable prompt section. */
export function contextFilesSection(files: DurableCustomizations['contextFiles']): PromptSection {
  return section('context_files', () => {
    if (files.length === 0) return undefined
    const blocks = files.map((file) => `## ${file.path}\n\n${file.content}`)
    return `# Project Context\n\nProject-specific instructions and guidelines:\n\n${blocks.join('\n\n')}`
  })
}

/** Render curated `MEMORY.md` files as a bounded read-only index with explicit provenance. */
export function formatMemorySection(
  files: DurableCustomizations['memoryFiles']
): string | undefined {
  if (files.length === 0) return undefined
  const blocks = files.map((file) => `## ${file.path} (${file.scope})\n\n${file.content}`)
  return `# Curated Memory\n\nBounded read-only memory index (modifications require explicit user approval):\n\n${blocks.join('\n\n')}`
}

export function memorySection(files: DurableCustomizations['memoryFiles']): PromptSection {
  return section('memory', () => formatMemorySection(files))
}

/** The customizations extension, built from already-discovered resources. */
export function customizationsExtension(found: DurableCustomizations): Extension<ToolRegistration> {
  return defineExtension({
    name: 'openpi.customizations',
    sections: [
      contextFilesSection(found.contextFiles),
      memorySection(found.memoryFiles),
      skillsSection(found.skills),
      promptsSection(found.prompts),
    ],
  })
}

/** Dynamic per-conversation customizations extension for a shared multi-conversation Harness. */
export function dynamicCustomizationsExtension(
  resolve: (
    cwd?: string,
    meta?: { conversationId: number; read: DocumentReader; context: Context }
  ) => Promise<DurableCustomizations>
): Extension<ToolRegistration> {
  return defineExtension({
    name: 'openpi.customizations',
    sections: [
      section('context_files', async (input, context) => {
        const found = await resolve(input.agent.cwd, {
          conversationId: Number(input.conversationId),
          read: input.read,
          context,
        })
        if (found.contextFiles.length === 0) return undefined
        const blocks = found.contextFiles.map((file) => `## ${file.path}\n\n${file.content}`)
        return `# Project Context\n\nProject-specific instructions and guidelines:\n\n${blocks.join('\n\n')}`
      }),
      section('memory', async (input, context) => {
        const found = await resolve(input.agent.cwd, {
          conversationId: Number(input.conversationId),
          read: input.read,
          context,
        })
        return formatMemorySection(found.memoryFiles)
      }),
      section('skills', async (input, context) => {
        const [found, policy] = await Promise.all([
          resolve(input.agent.cwd, {
            conversationId: Number(input.conversationId),
            read: input.read,
            context,
          }),
          input.read.snapshot(ConversationPolicyDoc, input.conversationId, context),
        ])
        const allowedSkills = policy?.presetBounds?.allowedSkills
        const skills = allowedSkills?.length
          ? found.skills.filter((skill) =>
              allowedSkills.some((name) => name.toLowerCase() === skill.name.toLowerCase())
            )
          : found.skills
        return formatSkillsIndex(skills, !found.isRemote)
      }),
      section('prompts', async (input, context) => {
        const policy = await input.read.snapshot(
          ConversationPolicyDoc,
          input.conversationId,
          context
        )
        if (policy?.rootConversationId !== undefined) return undefined
        const found = await resolve(input.agent.cwd, {
          conversationId: Number(input.conversationId),
          read: input.read,
          context,
        })
        if (found.prompts.length === 0) return undefined
        const lines = found.prompts.map((prompt) => {
          const hint = prompt.argumentHint ? ` ${prompt.argumentHint}` : ''
          const description = prompt.description ? ` — ${prompt.description}` : ''
          return `- /${prompt.name}${hint}${description}`
        })
        return `The user can invoke these prompt templates by name:\n\n${lines.join('\n')}`
      }),
    ],
  })
}

/** Discover, then build the extension. Kept together so callers cannot forget the await. */
export async function loadCustomizationsExtension(
  roots: Parameters<typeof import('./customizations').discoverCustomizations>[0]
): Promise<{ extension: Extension<ToolRegistration>; found: DurableCustomizations }> {
  const { discoverCustomizations } = await import('./customizations')
  const found = await discoverCustomizations(roots)
  return { extension: customizationsExtension(found), found }
}

/**
 * Expand a `/template args` or `/skill:name` input into its body. Input that is neither is returned
 * unchanged — the caller decides whether an unchanged `/name` is an error (`prompt`) or fine
 * (`steer`/`follow_up`), which is what the SDK path does.
 */
export function expandInput(text: string, found: DurableCustomizations): string {
  const skill = skillInvocation(text, found)
  if (skill !== undefined) return skill
  const templates = found.prompts.map((prompt) => ({ name: prompt.name, content: prompt.body }))
  return expandPromptTemplateText(text, templates).text
}

/** `/skill:name args` → the skill's instructions, with any arguments appended. */
function skillInvocation(text: string, found: DurableCustomizations): string | undefined {
  if (!text.startsWith('/skill:')) return undefined
  const rest = text.slice('/skill:'.length)
  const space = rest.indexOf(' ')
  const name = space === -1 ? rest : rest.slice(0, space)
  const args = space === -1 ? '' : rest.slice(space + 1).trim()
  const skill = found.skills.find((candidate) => candidate.name === name)
  if (!skill) return undefined
  const body = `# ${skill.name}\n\n${skill.body}\n\nBase directory: ${skill.baseDir}`
  return args ? `${body}\n\n${args}` : body
}
