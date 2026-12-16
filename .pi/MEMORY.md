# Project Memory

## Runtime & TypeScript Invariants

- Zod `.refine()` callbacks must never throw: calling `new URL(value)` inside `.refine()` can crash Electron main during `safeParse()`. Guard with `URL.canParse()` first.
- `pi-durable` `defineDoc<T extends JsonObject>` fails `TS2344` if given an `interface`; always use `type` for durable document state shapes.
- `pi-durable` forbids `tx.signal(...)` after a doc write in the same transaction; signal woken tasks in separate commits.
- Settings string-array keys (`defaultTools`): an empty array disables all tools while an absent key uses defaults — delete emptied keys instead of writing `[]`.

## Security & Filesystem Invariants

- `fs.existsSync()` treats dangling symlinks as absent; authorization must use `lstat`, reject symlink components, and enforce canonical containment (`O_NOFOLLOW`/atomic ops at mutation time).
- Reverse Git hunk actions must validate both `---` and `+++` paths, not only the new path.
- `app.asar` inspection is read-only: use `npx asar extract <app.asar> <temp-dir>` (`asar extract-file` without a safe destination can overwrite cwd).

## Tooling, Lint & Lockfiles

- Lint stack: `oxlint` + `oxfmt` with vendored anti-slop plugin (`tools/oxlint/anti-slop`), including the 300-LOC max-file-size rule.
- `.oxfmtrc.json` ignores markdown/yaml/html to avoid prose churn; `eslint-disable-next-line` must sit on the exact line of a multiline expression.
- CI installs via `npm ci`, so `package-lock.json` is authoritative; regenerate `package-lock.json` and `pnpm-lock.yaml` together when dependencies change.

## Release & Packaging

- Tag-triggered release workflows must validate the tag against package versions and scope uploads to that exact version/arch (never recursive `release/**`).
- macOS auto-updater requires ZIP artifacts; native arm64/x64 jobs must publish one combined `latest-mac.yml` referencing both architecture-named ZIPs.
- Inspect Electron and unpacked native Mach-O binaries (`node-pty`, `fff`, etc.) with `file -b` on their native runner before upload to prevent cross-arch packaging leaks.
- Scope `BREW_TAP_TOKEN` strictly to Homebrew steps, never as a publish-job env var.
