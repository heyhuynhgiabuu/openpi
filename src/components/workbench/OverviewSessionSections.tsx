import { ExternalLink, FileCode2, FileText, Paperclip, Sparkles } from '@/lib/icons'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { FileIcon } from '../../lib/fileIcons'
import type { OverviewSectionKey, OverviewSectionsVisibility } from '../../lib/overviewSections'
import type { OverviewSessionSummary } from '../../lib/overviewSessionSummary'

const SECTION_PAGE_SIZE = 4

export interface OverviewSessionSectionsProps {
  summary: OverviewSessionSummary
  visibleSections?: Partial<OverviewSectionsVisibility>
  onOpenFile?: (relPath: string) => void
  onOpenExternal?: (url: string) => void
}

interface SessionSectionShellProps {
  title: string
  count: number
  expanded: boolean
  onToggleExpanded: () => void
  children: import('@solidjs/web').JSX.Element
}

function SessionSectionShell(props: SessionSectionShellProps) {
  const hiddenCount = createMemo(() => Math.max(0, props.count - SECTION_PAGE_SIZE))
  return (
    <section class="rp-overview-section" aria-label={props.title}>
      <div class="rp-overview-section-header">
        <span>{props.title}</span>
        <span class="rp-overview-count">{props.count}</span>
      </div>
      <div class="rp-overview-subagent-list">{props.children}</div>
      <Show when={hiddenCount() > 0}>
        <button type="button" class="rp-overview-show-more" onClick={props.onToggleExpanded}>
          {props.expanded ? 'Show fewer' : 'See all'}
        </button>
      </Show>
    </section>
  )
}

export function OverviewSessionSections(props: OverviewSessionSectionsProps) {
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({})

  const isExpanded = (key: string) => Boolean(expanded()[key])
  const toggleExpanded = (key: string) => setExpanded((prev) => ({ ...prev, [key]: !prev[key] }))

  const showSection = (key: OverviewSectionKey) => props.visibleSections?.[key] !== false

  const visibleArtifacts = createMemo(() =>
    isExpanded('artifacts')
      ? props.summary.artifacts
      : props.summary.artifacts.slice(0, SECTION_PAGE_SIZE)
  )
  const visibleModified = createMemo(() =>
    isExpanded('modifiedFiles')
      ? props.summary.modifiedFiles
      : props.summary.modifiedFiles.slice(0, SECTION_PAGE_SIZE)
  )
  const visibleUploads = createMemo(() =>
    isExpanded('uploads')
      ? props.summary.uploads
      : props.summary.uploads.slice(0, SECTION_PAGE_SIZE)
  )
  const visibleSkills = createMemo(() =>
    isExpanded('skillsUsed')
      ? props.summary.skillsUsed
      : props.summary.skillsUsed.slice(0, SECTION_PAGE_SIZE)
  )
  const visibleLinks = createMemo(() =>
    isExpanded('links') ? props.summary.links : props.summary.links.slice(0, SECTION_PAGE_SIZE)
  )

  return (
    <>
      <Show when={showSection('artifacts') && props.summary.artifacts.length > 0}>
        <SessionSectionShell
          title="Artifacts"
          count={props.summary.artifacts.length}
          expanded={isExpanded('artifacts')}
          onToggleExpanded={() => toggleExpanded('artifacts')}
        >
          <For each={visibleArtifacts()}>
            {(item) => (
              <Show
                when={item.workspacePath}
                fallback={
                  <div class="rp-overview-entry rp-overview-entry--static" title={item.displayPath}>
                    <FileText size={13} class="rp-overview-icon" />
                    <span class="rp-overview-subagent-name">{item.name}</span>
                  </div>
                }
              >
                {(relPath) => (
                  <button
                    type="button"
                    class="rp-overview-subagent rp-overview-entry"
                    title={item.displayPath}
                    onClick={() => props.onOpenFile?.(relPath())}
                  >
                    <FileIcon name={item.name} size={13} />
                    <span class="rp-overview-subagent-name">{item.name}</span>
                  </button>
                )}
              </Show>
            )}
          </For>
        </SessionSectionShell>
      </Show>

      <Show when={showSection('modifiedFiles') && props.summary.modifiedFiles.length > 0}>
        <SessionSectionShell
          title="Modified Files"
          count={props.summary.modifiedFiles.length}
          expanded={isExpanded('modifiedFiles')}
          onToggleExpanded={() => toggleExpanded('modifiedFiles')}
        >
          <For each={visibleModified()}>
            {(item) => (
              <Show
                when={item.workspacePath}
                fallback={
                  <div class="rp-overview-entry rp-overview-entry--static" title={item.displayPath}>
                    <FileCode2 size={13} class="rp-overview-icon" />
                    <span class="rp-overview-subagent-name">{item.name}</span>
                  </div>
                }
              >
                {(relPath) => (
                  <button
                    type="button"
                    class="rp-overview-subagent rp-overview-entry"
                    title={item.displayPath}
                    onClick={() => props.onOpenFile?.(relPath())}
                  >
                    <FileIcon name={item.name} size={13} />
                    <span class="rp-overview-subagent-name">{item.name}</span>
                  </button>
                )}
              </Show>
            )}
          </For>
        </SessionSectionShell>
      </Show>

      <Show when={showSection('uploads') && props.summary.uploads.length > 0}>
        <SessionSectionShell
          title="Uploads"
          count={props.summary.uploads.length}
          expanded={isExpanded('uploads')}
          onToggleExpanded={() => toggleExpanded('uploads')}
        >
          <For each={visibleUploads()}>
            {(item) => (
              <Show
                when={item.workspacePath}
                fallback={
                  <div class="rp-overview-entry rp-overview-entry--static" title={item.displayPath}>
                    <Paperclip size={13} class="rp-overview-icon" />
                    <span class="rp-overview-subagent-name">{item.name}</span>
                  </div>
                }
              >
                {(relPath) => (
                  <button
                    type="button"
                    class="rp-overview-subagent rp-overview-entry"
                    title={item.displayPath}
                    onClick={() => props.onOpenFile?.(relPath())}
                  >
                    <Paperclip size={13} class="rp-overview-icon" />
                    <span class="rp-overview-subagent-name">{item.name}</span>
                  </button>
                )}
              </Show>
            )}
          </For>
        </SessionSectionShell>
      </Show>

      <Show when={showSection('skillsUsed') && props.summary.skillsUsed.length > 0}>
        <SessionSectionShell
          title="Skills Used"
          count={props.summary.skillsUsed.length}
          expanded={isExpanded('skillsUsed')}
          onToggleExpanded={() => toggleExpanded('skillsUsed')}
        >
          <For each={visibleSkills()}>
            {(item) => (
              <Show
                when={item.workspacePath}
                fallback={
                  <div
                    class="rp-overview-entry rp-overview-entry--static"
                    title={item.location ?? item.name}
                  >
                    <Sparkles size={13} class="rp-overview-icon" />
                    <span class="rp-overview-subagent-name">{item.name}</span>
                  </div>
                }
              >
                {(relPath) => (
                  <button
                    type="button"
                    class="rp-overview-subagent rp-overview-entry"
                    title={item.location ?? item.name}
                    onClick={() => props.onOpenFile?.(relPath())}
                  >
                    <Sparkles size={13} class="rp-overview-icon" />
                    <span class="rp-overview-subagent-name">{item.name}</span>
                  </button>
                )}
              </Show>
            )}
          </For>
        </SessionSectionShell>
      </Show>

      <Show when={showSection('links') && props.summary.links.length > 0}>
        <SessionSectionShell
          title="Links"
          count={props.summary.links.length}
          expanded={isExpanded('links')}
          onToggleExpanded={() => toggleExpanded('links')}
        >
          <For each={visibleLinks()}>
            {(item) => (
              <button
                type="button"
                class="rp-overview-subagent rp-overview-entry"
                title={item.url}
                onClick={() => props.onOpenExternal?.(item.url)}
              >
                <ExternalLink size={12} class="rp-overview-icon" />
                <span class="rp-overview-subagent-name">{item.label}</span>
              </button>
            )}
          </For>
        </SessionSectionShell>
      </Show>
    </>
  )
}
