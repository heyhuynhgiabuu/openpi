# OpenPi Agent Reference

Reference details moved out of `AGENTS.md` to keep the Turn-0 system prompt compact. Read on demand when working on sessions, customizations, E2E QA, or releases.

## Direction & Decision Docs

- **Durable runtime & remote surfaces (owner decision 2026-10-27, [#33](https://github.com/heyhuynhgiabuu/openpi/issues/33)):** OpenPi runs on `@earendil-works/pi-durable@1.10.0` (MultiDurableHarness in Electron main, zero `pi-coding-agent` / `pi-tui`), with staged remote surfaces (SSH + untrusted PWA mobile client: read-only → approvals → prompt).
- Binding security requirements: `docs/decisions/2026-09-13-remote-access-deferred.md`
- Runtime & remote sequencing: `docs/decisions/2026-10-27-durable-runtime-remote-surfaces.md`
- Browser automation (`openpi.browser`): `docs/decisions/2026-12-13-agent-browser-automation.md`
- Permission modes (`Strict` / `Scoped` / `YOLO`): `docs/decisions/2026-12-15-permission-modes.md`
- PR workflow: `docs/development/prWorkflow.md`

## Pi Concepts & Session Semantics

### Session Trees & JSONL v3 Import

- Historical Pi CLI sessions live at `~/.pi/agent/sessions/<path-slug>_<name>.jsonl`. Each line is a `SessionEntry` (`type`, `id`, `parentId`, `timestamp`) with entry kinds such as `session`, `message`, `model_change`, `thinking_level_change`, `compaction`, `branch_summary`, `custom`, `custom_message`, `label`, `session_info`.
- Unknown entry kinds must parse as opaque entries and never invalidate a session.
- Preserve branching trees — never flatten sessions into a linear chat log. The one-time JSONL v3 importer preserves original files untouched.

### Message Queue Semantics

- **Steer**: delivered after the current turn's tool calls, before the next LLM call.
- **Follow-up**: delivered only when the agent fully settles.
- **Abort**: cancels the run; pending queued inputs return to the composer.
- `queue_update` events drive pending chips in the UI.

### UI-Driving Event Stream

`agent_start/end` · `turn_start/end` · `message_start/update/end` (text/thinking/toolcall deltas) · `tool_execution_start/update/end` · `queue_update` · `compaction_start/end` · `auto_retry_start/end` · `extension_error`.

### Customizations & Discovery

| OpenPi UI | Pi concept | Discovery |
|---|---|---|
| Extensions | Extensions (`.ts`) | `~/.pi/agent/extensions/`, `.pi/extensions/` |
| Skills | Skills (`SKILL.md` dirs) | `~/.pi/agent/skills/`, `.pi/skills/`, `.agents/skills/`, ancestors |
| Prompts | Prompt Templates (`.md`) | `~/.pi/agent/prompts/`, `.pi/prompts/` |
| Themes | Themes | `~/.pi/agent/themes/`, `.pi/themes/` |
| Agents | Subagent Presets (`.md`) | `~/.pi/agent/agents/`, `.pi/agents/` |
| Packages | Pi Packages (npm/git) | `settings.json` `packages` array |

- Project-local `AGENTS.md`/`CLAUDE.md`, `.pi/MEMORY.md`, `.pi/agents/*.md`, `.pi/mcp.json`, skills, and extensions require explicit workspace trust before loading.
- Never load extensions in the renderer, never pass factory functions over IPC, and never silently install packages.
- Customizations panel AI wizard prompts the active Pi session so Pi writes resource files with its own tools (no direct file-writing API from renderer or main).

### Product Surface Layout

- Left drawer: navigation & workspace-grouped sessions sidebar.
- Center: conversation or docked file preview (not a blocking modal or new permanent pane).
- Right: live Git panel (`+N -N`, M/A/D badges, explicit-path staging only — never `git add .`/`-A`), tree, diff (`@pierre/diffs`), review, subagents.
- Bottom: terminal (`xterm.js` + `node-pty` in Electron main).
- Command palette: `⇧⌘P`.

## E2E Policy (owner decision 2026-12-12)

The committed Playwright suite is minimal:
- `durableGate.spec.ts` (pinned by CI, `scripts/assertGateRan.mjs`, and `tests/ciDurableGate.test.ts`)
- `adeSurfaces.spec.ts` (run in CI)
- `smoke.spec.ts` (sandbox/preload baseline)
- `durablePrompt.spec.ts` (manual pre-release)

Feature E2E checks are **QA evidence, not a permanent suite**: write them as `tests/e2e/qa-<topic>.spec.ts` (gitignored), run in the PR worktree, cite the run in the PR, and delete with the worktree after merge. Durable regression coverage belongs in unit/component tests.

## Release & Changelog Rules

Before tagging or claiming a release:

1. Run `git log --oneline <previous-tag>..HEAD` and inspect every included commit.
2. Update `CHANGELOG.md` with concrete user-facing notes grouped under `Added` / `Fixed` / `Changed` (one-line bullets with PR/issue links or short commit ids; no placeholders).
3. Re-check release automation: `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `scripts/release.mjs`, `scripts/extract-release-notes.mjs`, and `electron-builder.json` (`CHANGELOG.md` must remain in `extraResources` for the What's New modal).
