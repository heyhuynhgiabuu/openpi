# Plan & Walkthrough Review

OpenPi can surface agent-written **plan** and **walkthrough** documents and let you
review them in the file preview: proceed with a plan, or send line comments back as
feedback — all through ordinary prompts. OpenPi never writes these files itself and
never gates a tool on them; the contract is purely markdown + frontmatter on disk.

## Contract

The agent writes markdown under the workspace's `.pi/artifacts/` folder (top level or
exactly one subfolder deep) with a leading `---` frontmatter block:

| File | `openpi` | Typical `status` | Purpose |
|---|---|---|---|
| `.pi/artifacts/plans/<slug>.md` | `plan` | `awaiting_review` | Written before implementing; the agent **ends its turn** after writing so you can review. |
| `.pi/artifacts/walkthroughs/<slug>.md` | `walkthrough` | (optional) | Written after implementing; what changed, how to verify. |

Frontmatter keys (all optional except `openpi`):

```markdown
---
openpi: plan
status: awaiting_review
---

# Plan: <title>
…
```

- `openpi` — `plan` or `walkthrough`; any other value (or none) means the file is ignored.
- `status` — free-form (`awaiting_review`, `approved`, …), shown in the review bar.
- First `# ` heading becomes the display title; otherwise the filename slug is used.

Task lists may still live in `.pi/artifacts/<slug>/TODO.md` / `TODO.md` — the existing
TODO tray behaviour is unchanged.

The artifact watcher polls `.pi/artifacts/` every 2 s (≤ 50 `.md` files, first 16 KB
each, one subfolder level) and pushes `documents` on the `ARTIFACT_UPDATE` IPC event.
Remote workspaces have no local folder, so no documents appear there.

## How review works

Open a matching file in the preview. OpenPi forces the **raw view** (the markdown render
has no line-comment gutter) and shows an action bar above it:

- **Plan** — `Plan · {status}` with two buttons:
  - **Proceed** sends `Proceed with the plan in {path}.`
  - **Send feedback** sends `Revise the plan in {path} per these comments, then end your turn.` (enabled only when the file has line comments).
- **Walkthrough** — `Walkthrough` with **Send feedback** only:
  `Address these comments on the walkthrough in {path}.`

Both buttons are ordinary prompt sends: they go through the same composer pipeline, so
pending `<file_comment>` gutter comments are prefixed automatically and queue/steer
semantics are unchanged. Buttons are disabled while the agent is streaming.

## Installing the prompt template

Nothing is installed automatically — this is opt-in. Copy the template below to
`.pi/prompts/plan.md` in your workspace (Pi picks it up as the `/plan` prompt template;
frontmatter `description` / `argument-hint` follow the standard prompt format):

```markdown
---
description: Draft an implementation plan, save it for review, and stop.
argument-hint: <task description>
---

Task: $ARGUMENTS

Write your implementation plan for the task to `.pi/artifacts/plans/<short-slug>.md`
with exactly this frontmatter at the top:

---
openpi: plan
status: awaiting_review
---

Followed by a `# Plan: <title>` heading and the plan body (context, approach,
file-by-file changes, verification).

Then **end your turn** — do not implement anything until the user tells you to
proceed. The user will either say "proceed" or send you line comments to revise
the plan; in the latter case update the same file and end your turn again.
```

A matching walkthrough template (`.pi/prompts/walkthrough.md`):

```markdown
---
description: Write a walkthrough of the change you just made.
---

Write `.pi/artifacts/walkthroughs/<short-slug>.md` with this frontmatter:

---
openpi: walkthrough
---

Followed by a `# Walkthrough: <title>` heading and a body covering what changed,
why, and how to verify it. Then end your turn.
```

The user reviews the document, clicks **Proceed**, or attaches gutter comments and
clicks **Send feedback**; each send is a normal prompt, so the agent simply continues.
