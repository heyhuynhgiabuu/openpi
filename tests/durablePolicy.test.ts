import { homedir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ToolCall } from '@earendil-works/pi-ai'
import type { Context } from '@earendil-works/chord/context'
import type { HookApi } from '@earendil-works/pi-durable'
import { describe, expect, it, vi } from 'vitest'
import {
  beforeToolPolicy,
  evaluateToolPolicy,
  policyToolHooks,
} from '../electron/pi/durable/policy'
import type { ExtensionUiRequest } from '../src/lib/extensionUiTypes'
import { formatRemoteWorkspaceKey } from '../src/lib/workspaceLocation'

/** Phase 8.2b: the durable runtime blocks what the desktop policy blocks in the SDK path. */

type Args = ToolCall['arguments']

function call(name: string, args: Args): ToolCall {
  return { type: 'toolCall', id: 'call-1', name, arguments: args }
}

describe('durable tool policy', () => {
  it('blocks hard-protected paths unconditionally', () => {
    const decision = beforeToolPolicy(call('write', { path: '~/.ssh/id_rsa' }))
    expect(decision?.block).toContain('desktop policy')
  })

  it('hard-blocks writes into .git metadata locally and on remote workspaces', () => {
    const local = beforeToolPolicy(call('write', { path: '/tmp/openpi-ok/.git/hooks/pre-commit' }))
    expect(local?.block).toContain('git-metadata')
    const remote = beforeToolPolicy(call('write', { path: '.GIT/config' }), {
      workspacePath: formatRemoteWorkspaceKey('devbox', '/srv/app'),
      isRemote: true,
    })
    expect(remote?.block).toContain('remote-git-metadata')
  })

  it('hard-blocks read on .git metadata locally and remotely (including @-prefix, file://, and Unicode spaces)', async () => {
    const localWs = path.resolve('/tmp/openpi-ok')
    const localGitFileUrl = pathToFileURL(path.join(localWs, '.git', 'config')).href.replace(
      '.git',
      '%2egit'
    )
    const localGitSingleSlashUrl = localGitFileUrl.replace(/^file:\/\/\//, 'file:/')
    const sshFileUrl = pathToFileURL(path.join(homedir(), '.ssh', 'id_rsa')).href

    for (const target of [
      '.git/config',
      path.join(localWs, '.git', 'HEAD'),
      '@.git/config',
      '@\u00A0/../.git/config',
      localGitFileUrl,
      `@${localGitFileUrl}`,
      localGitSingleSlashUrl,
    ]) {
      const decision = beforeToolPolicy(call('read', { path: target }), {
        workspacePath: localWs,
      })
      expect(decision?.block, target).toContain('git-metadata')
    }
    expect(
      beforeToolPolicy(call('write', { path: sshFileUrl }), {
        workspacePath: localWs,
      })?.block
    ).toContain('ssh-dir')

    for (const target of [
      '.git/config',
      '@.git/config',
      '@\u00A0/../.git/HEAD',
      'file:///srv/app/%2egit/config',
      '@file:///srv/app/%2egit/config',
    ]) {
      const decision = beforeToolPolicy(call('read', { path: target }), {
        workspacePath: formatRemoteWorkspaceKey('devbox', '/srv/app'),
        isRemote: true,
      })
      expect(decision?.block, target).toContain('remote-git-metadata')
    }
    for (const target of ['file:///etc/shadow', 'file:/etc/shadow']) {
      expect(
        beforeToolPolicy(call('read', { path: target }), {
          workspacePath: formatRemoteWorkspaceKey('devbox', '/srv/app'),
          isRemote: true,
        })?.block,
        target
      ).toContain('remote-etc')
    }
    expect(
      await evaluateToolPolicy(call('write', { path: 'src/a.txt' }), {
        workspacePath: formatRemoteWorkspaceKey('winbox', 'C:\\Users\\me\\proj'),
        isRemote: true,
        ask: vi.fn(async (req: ExtensionUiRequest) => ({ id: req.id, confirmed: false })),
      })
    ).toBeUndefined()
  })

  it('lets ordinary workspace writes through', () => {
    expect(beforeToolPolicy(call('write', { path: '/tmp/openpi-ok/file.txt' }))).toBeUndefined()
  })

  it('checks edit arguments too (filePath)', () => {
    const decision = beforeToolPolicy(call('edit', { filePath: '~/.ssh/id_ed25519' }))
    expect(decision?.block).toContain('desktop policy')
  })

  it('blocks high-risk shell commands', () => {
    const decision = beforeToolPolicy(call('bash', { command: 'git push --force origin main' }))
    expect(decision?.block).toContain('force-push')
  })

  it('allows ordinary shell commands', () => {
    expect(beforeToolPolicy(call('bash', { command: 'npm test' }))).toBeUndefined()
  })

  it('ignores tools it does not police', () => {
    expect(beforeToolPolicy(call('read', { path: '/tmp/openpi-ok/file.txt' }))).toBeUndefined()
    expect(beforeToolPolicy(call('codemode', { code: 'return 1' }))).toBeUndefined()
  })

  it('tolerates non-string and missing arguments without throwing', () => {
    expect(beforeToolPolicy(call('write', { path: 42 }))).toBeUndefined()
    expect(beforeToolPolicy(call('write', {}))).toBeUndefined()
  })

  it('prompts for soft and scope protected paths when ask is wired and fails closed on deny/cancel', async () => {
    const asked: ExtensionUiRequest[] = []
    const approve = vi.fn(async (req: ExtensionUiRequest) => {
      asked.push(req)
      return { id: req.id, confirmed: true }
    })
    const deny = vi.fn(async (req: ExtensionUiRequest) => ({ id: req.id, confirmed: false }))
    const cancel = vi.fn(async (req: ExtensionUiRequest) => ({
      id: req.id,
      cancelled: true,
      confirmed: true,
    }))

    // Hard rules remain unconditionally blocked without invoking `ask`.
    const hard = await evaluateToolPolicy(call('write', { path: '~/.ssh/id_rsa' }), {
      workspacePath: '/tmp/ws',
      ask: approve,
    })
    expect(hard?.block).toContain('desktop policy')
    expect(approve).not.toHaveBeenCalled()

    // Soft rule (~/.zshrc) approved -> allowed; denied/cancelled -> blocked.
    expect(
      await evaluateToolPolicy(call('write', { path: '~/.zshrc' }), {
        workspacePath: '/tmp/ws',
        ask: approve,
      })
    ).toBeUndefined()
    expect(asked[0]?.method).toBe('confirm')

    const deniedSoft = await evaluateToolPolicy(call('write', { path: '~/.zshrc' }), {
      workspacePath: '/tmp/ws',
      ask: deny,
    })
    expect(deniedSoft?.block).toContain('confirmation denied')

    // Out-of-workspace `read` is now scope-gated (blocks without approval / prompts when ask is wired),
    // while configured read-only skill roots (e.g. ~/.pi/agent/skills) pass without prompting.
    const blockedOutsideRead = await evaluateToolPolicy(
      call('read', { path: '/tmp/other-project/secret.txt' }),
      { workspacePath: '/tmp/ws' }
    )
    expect(blockedOutsideRead?.block).toContain('outside-workspace')

    expect(
      await evaluateToolPolicy(
        call('read', { path: path.join(homedir(), '.pi', 'agent', 'skills', 'demo', 'SKILL.md') }),
        {
          workspacePath: '/tmp/ws',
          ask: approve,
        }
      )
    ).toBeUndefined()
    expect(approve).toHaveBeenCalledTimes(1)

    const deniedOutsideRead = await evaluateToolPolicy(
      call('read', { path: '/tmp/other-project/secret.txt' }),
      { workspacePath: '/tmp/ws', ask: deny }
    )
    expect(deniedOutsideRead?.block).toContain('confirmation denied')

    // Scope rule (outside workspace) cancelled -> fails closed even if confirmed: true is present.
    const cancelledScope = await evaluateToolPolicy(
      call('write', { path: '/tmp/other-project/file.txt' }),
      { workspacePath: '/tmp/ws', ask: cancel }
    )
    expect(cancelledScope?.block).toContain('confirmation denied')
  })
})

it('passes the hook conversation id through to ask', async () => {
  const ask = vi.fn(async (req: ExtensionUiRequest) => ({ id: req.id, confirmed: true }))
  const hooks = policyToolHooks({ workspacePath: '/tmp/ws', ask })
  // SAFETY: beforeTool only reads api.conversationId and context.abortSignal;
  // a fuller HookApi/Context would touch services the policy hook never calls.
  const api = { conversationId: 7 } as unknown as HookApi
  const context = { abortSignal: new AbortController().signal } as unknown as Context
  const beforeTool = hooks.beforeTool
  if (!beforeTool) throw new Error('policyToolHooks must install beforeTool')
  // ~/.zshrc is a soft protected-path violation, so the gate must ask.
  const decision = await beforeTool(call('write', { path: '~/.zshrc' }), api, context)
  expect(decision).toBeUndefined()
  expect(ask).toHaveBeenCalledWith(
    expect.objectContaining({ method: 'confirm' }),
    expect.anything(),
    7
  )
})

describe('MCP evaluate_script policy', () => {
  const scriptCall = (name: string, script = '() => document.title') =>
    call(name, { function: script })

  it('asks with a confirm carrying the server name and script preview', async () => {
    const asked: ExtensionUiRequest[] = []
    const approve = vi.fn(async (req: ExtensionUiRequest) => {
      asked.push(req)
      return { id: req.id, confirmed: true }
    })
    const decision = await evaluateToolPolicy(
      scriptCall('mcp__chrome_devtools__evaluate_script', '() => fetch("https://x")'),
      { workspacePath: '/tmp/ws', ask: approve }
    )
    expect(decision).toBeUndefined()
    expect(asked).toHaveLength(1)
    const req = asked[0]
    if (req?.method !== 'confirm') throw new Error('expected a confirm request')
    expect(req.title).toContain('JavaScript')
    expect(req.message).toContain('chrome_devtools')
    expect(req.message).toContain('fetch')
  })

  it('denies and cancels block the call', async () => {
    const deny = vi.fn(async (req: ExtensionUiRequest) => ({ id: req.id, confirmed: false }))
    const cancel = vi.fn(async (req: ExtensionUiRequest) => ({ id: req.id, cancelled: true }))
    for (const ask of [deny, cancel]) {
      const decision = await evaluateToolPolicy(
        scriptCall('mcp__chrome_devtools__evaluate_script'),
        { workspacePath: '/tmp/ws', ask }
      )
      expect(decision?.block).toContain('browser script execution denied')
    }
  })

  it('truncates the script preview at 2 KB', async () => {
    const asked: ExtensionUiRequest[] = []
    const approve = vi.fn(async (req: ExtensionUiRequest) => {
      asked.push(req)
      return { id: req.id, confirmed: true }
    })
    await evaluateToolPolicy(scriptCall('mcp__s__evaluate_script', 'x'.repeat(5000)), {
      workspacePath: '/tmp/ws',
      ask: approve,
    })
    const req = asked[0]
    if (req?.method !== 'confirm') throw new Error('expected a confirm request')
    expect(req.message?.length).toBeLessThan(2048 + 200)
  })

  it('does not gate other MCP tools and blocks when no ask is configured', async () => {
    const ask = vi.fn(async (req: ExtensionUiRequest) => ({ id: req.id, confirmed: true }))
    expect(
      await evaluateToolPolicy(call('mcp__chrome_devtools__take_snapshot', {}), {
        workspacePath: '/tmp/ws',
        ask,
      })
    ).toBeUndefined()
    expect(ask).not.toHaveBeenCalled()
    expect(
      await evaluateToolPolicy(scriptCall('mcp__chrome_devtools__evaluate_script'), {
        workspacePath: '/tmp/ws',
      })
    ).toEqual({ block: 'Blocked by desktop policy: browser script execution denied' })
  })
})
