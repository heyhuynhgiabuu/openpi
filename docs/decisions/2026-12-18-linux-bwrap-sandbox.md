# Phase 2B: Linux `bwrap` (`bubblewrap`) Filesystem Sandbox

- **Date:** 2026-12-18
- **Status:** Accepted (Issue #417)
- **Related:** `AGENTS.md`, `ROADMAP.md`, `docs/decisions/2026-12-15-permission-modes.md`, `docs/decisions/2026-12-18-egress-proxy-network-sandbox.md`, `electron/services/sandboxPaths.ts`, `electron/services/linuxSandbox.ts`, `electron/services/linuxSandboxProbe.ts`, `electron/services/localSandbox.ts`, `electron/pi/durable/sandboxedEnv.ts`

---

## Context

Phase 2A (`macosSandbox.ts`) and Phase 2C (`egressProxy.ts` + `macosSandboxNetwork.ts`) provide kernel-enforced filesystem and opt-in network sandboxing on macOS via `/usr/bin/sandbox-exec`, while Linux hosts currently bypass OS sandboxing completely in `SandboxedExecutionEnv`.

---

## Architecture

1. **Filesystem-only scope on Linux (`backend: 'linux-bwrap'`, `scope: 'filesystem'`):**
   - Wraps local agent `ExecutionEnv.exec` calls on Linux inside `bubblewrap` (`bwrap`) via `argv` (never shell string-wrapping).
   - Resolves `bwrap` strictly from trusted system paths (`/usr/bin/bwrap`, `/bin/bwrap`, `/usr/local/bin/bwrap`) — never `PATH` (preventing workspace/user `PATH` spoofing).
   - Does **not** enable `--unshare-net` in Phase 2B: isolating loopback `127.0.0.1` prevents reaching Electron Main's Phase 2C loopback egress proxy without `slirp4netns` or UDS bridging. On Linux, `egressProxy` / `networkEgress` is ignored and UI labels keep network egress sandboxing explicitly `(macOS)`.

2. **Honest degradation vs active fail-closed invariant:**
   - Unlike macOS where `/usr/bin/sandbox-exec` ships with the OS, `bubblewrap` is an optional Linux package and unprivileged user namespaces may be restricted in containers or by Ubuntu 24.04 AppArmor (`kernel.apparmor_restrict_unprivileged_userns=1`).
   - Startup (`warmLocalSandbox`) and Settings/Composer status run `probeLinuxSandbox()`, testing real `bwrap` isolation (workspace write allowed, outside `--ro-bind` write denied, `/dev/null`-masked file read empty & write denied, `--tmpfs`-masked dir read denied).
   - When `probeLinuxSandbox()` reports `active: false`: UI honestly displays `Inactive` with actionable remediation (`Install bubblewrap (bwrap)...` or AppArmor/userns detail), startup logs a `[sandbox]` warning, and `SandboxedExecutionEnv` passes through to `inner.exec(...)` so Linux machines without `bwrap` remain usable under `openpi.policy` rails.
   - Once `probeLinuxSandbox()` reports `active: true`: every local agent `exec()` is wrapped in `bwrap` and **fails closed** (`ExecutionError('spawn_error', ...)`, never calling `inner.exec`) on unsafe workspace roots, temp dir preparation failures, or `bwrap` argument errors.

3. **Strict 4-phase mount ordering (`electron/services/linuxSandbox.ts`):**
   Mounts are emitted in strict phase order, sorted shallowest-first within each phase, canonicalized via `statSync`/`realpathSync`, and skipping dangling symlinks, `/dev/*`, unsafe roots, safe `.env` templates (`.env.{example,sample,template,dist}`), and descendants of already `--tmpfs`-masked directories:
   1. **Base read-only root + virtual FS + namespaces:** `--ro-bind / /`, `--dev /dev`, `--proc /proc`, `--tmpfs /tmp`, `--tmpfs /var/tmp` (when real dir distinct from `/tmp`), `--unshare-pid`, `--unshare-ipc`, `--unshare-uts`, `--die-with-parent`, `--new-session`, `--cap-drop ALL`. Keeps `/run` mounted read-only so `/etc/resolv.conf -> /run/systemd/resolve/stub-resolv.conf` DNS stays functional.
   2. **Workspace & temp binds (after `--tmpfs /tmp`, shallowest-first):** `--ro-bind` (when `readOnlyWorkspace: true` for Orchestrator plan phase) or `--bind` on `canonicalWs`, `--bind` on `canonicalTmp` (always writable even if nested inside `canonicalWs` or `/tmp`), and existing `extraWritableDirs` (skipping any ancestor of `canonicalWs` when `readOnlyWorkspace: true`).
   3. **Read-only `.git` protection (after workspace bind):** sorted shortest-first `--ro-bind` on resolved `.git` directories (`commondir` before worktree `gitdir`) plus nested `.git` directories and `.git` worktree pointer files.
   4. **Secret, hard-root & runtime AF_UNIX socket masking (last, so hard rules and runtime socket masks always win even if `XDG_RUNTIME_DIR` or `userData` is inside `ws`):** `--tmpfs` on existing `/run/user/<uid>`, canonical `$XDG_RUNTIME_DIR` (blocks `systemd --user` D-Bus, `gpg-agent`, keyring, and rootless container sockets), `hardProtectedRoots` (`userData`), `HOME_SECRET_SUBPATHS`, `/etc/sudoers.d`, and workspace `.env*` directories; `--ro-bind /dev/null` on existing canonical `/run/docker.sock`, `/run/podman/podman.sock`, `/run/containerd/containerd.sock`, `HOME_SECRET_LITERALS`, `HOME/id_*`, bounded BFS workspace `.env*` & SSH private key files (`maxDepth: 4`, `maxEntries: 2000`, skipping `.git`, `node_modules`, and symlinked dirs), and `/etc/shadow`, `/etc/gshadow`, `/etc/sudoers`.

---

## Documented Limitations & Trade-Offs

- **Existing-file masking vs dynamic creation:** `bwrap` bind-mounts mask `.env*` and SSH key files discovered at spawn time via bounded BFS (`maxDepth = 4`, `maxEntries = 2000`). Unlike macOS Seatbelt regex denies or Linux Landlock, a command cannot be prevented by mount namespaces alone from creating a brand-new `.env` file mid-command inside a writable workspace (subsequent `exec()` calls mask it, and `openpi.policy` still blocks `read`/`write`/`edit` tools).
- **Abstract AF_UNIX sockets:** Without `--unshare-net`, Linux abstract namespace sockets (`@dbus-...`, `@/tmp/.X11-unix/...`) remain in the host network namespace.
- **Linux CI verification:** `.github/workflows/ci.yml` installs `bubblewrap` in the `Verify` (`ubuntu-latest`) job and runs `tests/linuxSandboxKernel.test.ts` unconditionally when `CI=true` on Linux so real Ubuntu 24.04 AppArmor/kernel behavior is tested on every PR.
