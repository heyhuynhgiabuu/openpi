import { z } from 'zod'

export type OverviewSectionKey =
  | 'review'
  | 'files'
  | 'changes'
  | 'history'
  | 'terminal'
  | 'browser'
  | 'sideQuestion'
  | 'todos'
  | 'subagents'
  | 'artifacts'
  | 'modifiedFiles'
  | 'uploads'
  | 'skillsUsed'
  | 'links'

export type OverviewSectionsVisibility = Record<OverviewSectionKey, boolean>

export const DEFAULT_OVERVIEW_SECTIONS: OverviewSectionsVisibility = {
  review: true,
  files: true,
  changes: true,
  history: true,
  terminal: true,
  browser: true,
  sideQuestion: true,
  todos: true,
  subagents: true,
  artifacts: true,
  modifiedFiles: true,
  uploads: true,
  skillsUsed: true,
  links: true,
}

export const OVERVIEW_SECTION_ITEMS: readonly { key: OverviewSectionKey; label: string }[] = [
  { key: 'review', label: 'Review' },
  { key: 'files', label: 'Files' },
  { key: 'changes', label: 'Changes' },
  { key: 'history', label: 'History' },
  { key: 'terminal', label: 'Terminal' },
  { key: 'browser', label: 'Browser' },
  { key: 'sideQuestion', label: 'Side Question' },
  { key: 'todos', label: 'TODOs' },
  { key: 'subagents', label: 'Subagents' },
  { key: 'artifacts', label: 'Artifacts' },
  { key: 'modifiedFiles', label: 'Modified Files' },
  { key: 'uploads', label: 'Uploads' },
  { key: 'skillsUsed', label: 'Skills Used' },
  { key: 'links', label: 'Links' },
]

export const savedOverviewSectionsSchema = z
  .object({
    review: z.boolean().optional(),
    files: z.boolean().optional(),
    changes: z.boolean().optional(),
    history: z.boolean().optional(),
    terminal: z.boolean().optional(),
    browser: z.boolean().optional(),
    sideQuestion: z.boolean().optional(),
    todos: z.boolean().optional(),
    subagents: z.boolean().optional(),
    artifacts: z.boolean().optional(),
    modifiedFiles: z.boolean().optional(),
    uploads: z.boolean().optional(),
    skillsUsed: z.boolean().optional(),
    links: z.boolean().optional(),
  })
  .partial()

export function parseSavedOverviewSections(raw: string | null): OverviewSectionsVisibility {
  if (!raw) return { ...DEFAULT_OVERVIEW_SECTIONS }
  try {
    const parsed = savedOverviewSectionsSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) return { ...DEFAULT_OVERVIEW_SECTIONS }
    return { ...DEFAULT_OVERVIEW_SECTIONS, ...parsed.data }
  } catch {
    return { ...DEFAULT_OVERVIEW_SECTIONS }
  }
}
