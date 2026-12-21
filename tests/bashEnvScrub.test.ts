import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { MemoryStorage } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_BASH_TIMEOUT_SEC,
  QUIET_GIT_SSH,
  quietSshEnv,
  serverLike,
} from '../electron/pi/durable/bashGuards'
import { createOpenPiCodingTools, scrubLocalBashEnv } from '../electron/pi/durable/codingTools'
import { openMultiDurableHarness } from '../electron/pi/durable/multiHarness'
import { scrubPtyEnv, withoutElectronOwnVars } from '../electron/services/envScrub'
import { buildShellLaunchConfig } from '../electron/services/ptyShellIntegration'

describe('codingTools — local bash env scrubbing, Electron OWN_VARS, and bash guards', () => {
  it('strips sensitive credentials, OPENPI_*, and Electron OWN_VARS while keeping shell essentials', () => {
    const scrubbed = scrubLocalBashEnv({
      PATH: '/usr/bin:/bin',
      HOME: '/Users/dev',
      USER: 'dev',
      SSH_AUTH_SOCK: '/tmp/ssh-agent.sock',
      ANTHROPIC_API_KEY: 'sk-ant-secret',
      OPENAI_API_KEY: 'sk-openai-secret',
      GITHUB_TOKEN: 'ghp_secret',
      AWS_SECRET_ACCESS_KEY: 'aws-secret',
      DB_PASSWORD: 'hunter2',
      NPM_CONFIG__AUTHTOKEN: 'npm-secret',
      GOOGLE_APPLICATION_CREDENTIALS: '/tmp/gcp.json',
      MY_APIKEY: 'key-123',
      DB_CONNECTION_STRING: 'postgres://user:pass@host/db',
      SSH_PASSPHRASE: 'phrase',
      AUTH_JWT: 'eyJ.abc.def',
      BEARER_TOKEN: 'bearer-xyz',
      OPENPI_E2E_DURABLE: '1',
      OPENPI_INTERNAL_TOKEN: 'internal',
      ELECTRON_RUN_AS_NODE: '1',
      ELECTRON_RENDERER_URL: 'http://localhost:5173',
      CHROME_DESKTOP: 'openpi.desktop',
      FC_FONTATIONS: '1',
      LANG: 'en_US.UTF-8',
    })

    expect(scrubbed.PATH).toBe('/usr/bin:/bin')
    expect(scrubbed.HOME).toBe('/Users/dev')
    expect(scrubbed.SSH_AUTH_SOCK).toBe('/tmp/ssh-agent.sock')
    expect(scrubbed.LANG).toBe('en_US.UTF-8')

    expect(scrubbed.ANTHROPIC_API_KEY).toBeUndefined()
    expect(scrubbed.OPENAI_API_KEY).toBeUndefined()
    expect(scrubbed.GITHUB_TOKEN).toBeUndefined()
    expect(scrubbed.AWS_SECRET_ACCESS_KEY).toBeUndefined()
    expect(scrubbed.DB_PASSWORD).toBeUndefined()
    expect(scrubbed.NPM_CONFIG__AUTHTOKEN).toBeUndefined()
    expect(scrubbed.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined()
    expect(scrubbed.MY_APIKEY).toBeUndefined()
    expect(scrubbed.DB_CONNECTION_STRING).toBeUndefined()
    expect(scrubbed.SSH_PASSPHRASE).toBeUndefined()
    expect(scrubbed.AUTH_JWT).toBeUndefined()
    expect(scrubbed.BEARER_TOKEN).toBeUndefined()
    expect(scrubbed.OPENPI_E2E_DURABLE).toBeUndefined()
    expect(scrubbed.OPENPI_INTERNAL_TOKEN).toBeUndefined()
    expect(scrubbed.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(scrubbed.ELECTRON_RENDERER_URL).toBeUndefined()
    expect(scrubbed.CHROME_DESKTOP).toBeUndefined()
    expect(scrubbed.FC_FONTATIONS).toBeUndefined()
  })

  it('strips Electron OWN_VARS and daemon secrets in PTY shell launch while preserving user tokens and setting OPENPI_TERMINAL', () => {
    const clean = withoutElectronOwnVars({
      PATH: '/usr/bin',
      GITHUB_TOKEN: 'ghp_user_shell',
      OPENPI_USER_ZDOTDIR: '/Users/dev',
      ELECTRON_RUN_AS_NODE: '1',
      ELECTRON_RENDERER_URL: 'http://localhost:5173',
      NO_AT_BRIDGE: '1',
    })
    expect(clean.GITHUB_TOKEN).toBe('ghp_user_shell')
    expect(clean.OPENPI_USER_ZDOTDIR).toBe('/Users/dev')
    expect(clean.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(clean.ELECTRON_RENDERER_URL).toBeUndefined()
    expect(clean.NO_AT_BRIDGE).toBeUndefined()

    const prevRunAsNode = process.env.ELECTRON_RUN_AS_NODE
    const prevMasterKey = process.env.OPENPI_MASTER_KEY
    const prevCredDir = process.env.CREDENTIALS_DIRECTORY
    process.env.ELECTRON_RUN_AS_NODE = '1'
    process.env.OPENPI_MASTER_KEY = 'secret-master'
    process.env.CREDENTIALS_DIRECTORY = '/run/credentials'
    try {
      const launch = buildShellLaunchConfig('/bin/sh', process.cwd())
      expect(launch.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
      expect(launch.env.OPENPI_MASTER_KEY).toBeUndefined()
      expect(launch.env.CREDENTIALS_DIRECTORY).toBeUndefined()
      expect(launch.env.OPENPI_TERMINAL).toBe('1')
    } finally {
      if (prevRunAsNode === undefined) delete process.env.ELECTRON_RUN_AS_NODE
      else process.env.ELECTRON_RUN_AS_NODE = prevRunAsNode
      if (prevMasterKey === undefined) delete process.env.OPENPI_MASTER_KEY
      else process.env.OPENPI_MASTER_KEY = prevMasterKey
      if (prevCredDir === undefined) delete process.env.CREDENTIALS_DIRECTORY
      else process.env.CREDENTIALS_DIRECTORY = prevCredDir
    }
  })

  it('strips OPENPI_*, CREDENTIALS_DIRECTORY, and Electron OWN_VARS in scrubPtyEnv while preserving user tokens', () => {
    const clean = scrubPtyEnv({
      PATH: '/usr/bin',
      GITHUB_TOKEN: 'ghp_user_shell',
      OPENPI_TERMINAL: '1',
      OPENPI_USER_ZDOTDIR: '/Users/dev',
      OPENPI_MASTER_KEY: 'secret-key',
      OPENPI_KEY_FILE: '/etc/openpi/key',
      OPENPI_DAEMON_TOKEN: 'daemon-tok',
      OPENPI_REMOTE_TOKEN: 'remote-tok',
      CREDENTIALS_DIRECTORY: '/run/credentials',
      ELECTRON_RUN_AS_NODE: '1',
    })
    expect(clean.GITHUB_TOKEN).toBe('ghp_user_shell')
    expect(clean.OPENPI_TERMINAL).toBeUndefined()
    expect(clean.OPENPI_USER_ZDOTDIR).toBeUndefined()
    expect(clean.OPENPI_MASTER_KEY).toBeUndefined()
    expect(clean.OPENPI_KEY_FILE).toBeUndefined()
    expect(clean.OPENPI_DAEMON_TOKEN).toBeUndefined()
    expect(clean.OPENPI_REMOTE_TOKEN).toBeUndefined()
    expect(clean.CREDENTIALS_DIRECTORY).toBeUndefined()
    expect(clean.ELECTRON_RUN_AS_NODE).toBeUndefined()
  })

  it('detects foreground servers, applies quietSshEnv, and preserves coding-tools contract', () => {
    expect(DEFAULT_BASH_TIMEOUT_SEC).toBe(300)
    expect(serverLike('npm run dev')).toBe('npm run dev')
    expect(serverLike('npx vite --port 5173')).toContain('vite')
    expect(serverLike('tail -f app.log')).toBe('tail -f app.log')
    expect(serverLike('npm run build')).toBeUndefined()
    expect(serverLike('vite build')).toBeUndefined()
    expect(serverLike('npm run dev &')).toBeUndefined()
    expect(serverLike('timeout 5 npm run dev')).toBeUndefined()
    expect(serverLike('PI_ALLOW_SERVER=1 npm run dev')).toBeUndefined()
    expect(serverLike('PORT=3000 PI_ALLOW_SERVER=1 npm run dev')).toBeUndefined()
    expect(serverLike('env PI_ALLOW_SERVER=1 npm run dev')).toBeUndefined()
    // Per-segment only: setting PI_ALLOW_SERVER=1 on an earlier/quoted segment MUST NOT waive a later server.
    expect(serverLike('PI_ALLOW_SERVER=1 true && npm run dev')).toBe('npm run dev')
    expect(serverLike('echo "a\nPI_ALLOW_SERVER=1" && npm run dev')).toBe('npm run dev')
    // Quoted text mentioning server commands MUST NOT false-positive block harmless echo/printf.
    expect(serverLike("printf '%s\\n' 'example; npm run dev; done'")).toBeUndefined()
    expect(serverLike('echo "start with && vite --port 5173"')).toBeUndefined()
    // Shell comments (including apostrophes) and ANSI-C `$'...'` quotes MUST NOT swallow real server commands or trigger false positives.
    expect(serverLike("# don't hang\nnpm run dev")).toBe('npm run dev')
    expect(serverLike("echo hi # don't hang\nvite --port 5173")).toContain('vite')
    expect(serverLike('# example; npm run dev\necho ok')).toBeUndefined()
    expect(serverLike("printf $'it\\'s ok'; npm run dev")).toBe('npm run dev')
    expect(serverLike('echo ${#foo}; npm run dev')).toBe('npm run dev')
    expect(serverLike('echo \\ #foo; npm run dev')).toBe('npm run dev')
    expect(serverLike('echo a\\;#foo; npm run dev')).toBe('npm run dev')

    expect(quietSshEnv(process.cwd(), {}, () => false)).toEqual({
      SSH_ASKPASS: '',
      GIT_SSH_COMMAND: QUIET_GIT_SSH,
    })
    expect(quietSshEnv(process.cwd(), {}, () => true)).toEqual({ SSH_ASKPASS: '' })
    expect(quietSshEnv(process.cwd(), { GIT_SSH_COMMAND: 'custom-ssh' }, () => false)).toEqual({
      SSH_ASKPASS: '',
    })

    const ext = createOpenPiCodingTools()
    expect(ext.name).toBe('coding-tools')
    expect(ext.tools?.map((t) => t.name)).toEqual(['read', 'write', 'edit', 'bash'])
  })

  it('fails fast on unbounded serverLike bash commands and allows explicit timeout <= 60 or PI_ALLOW_SERVER=1', async () => {
    const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-bash-guard-')))
    const seenToolResults: string[] = []
    const faux = fauxProvider()
    faux.setResponses([
      () =>
        fauxAssistantMessage([fauxToolCall('bash', { command: 'npm run dev' }, { id: 'b1' })], {
          stopReason: 'toolUse',
        }),
      (ctx) => {
        seenToolResults.push(JSON.stringify(ctx.messages))
        return fauxAssistantMessage(
          [
            fauxToolCall(
              'bash',
              {
                command:
                  'node -e "console.log(\'override-ran\')" && PORT=3000 PI_ALLOW_SERVER=1 npm run dev',
              },
              { id: 'b2' }
            ),
          ],
          { stopReason: 'toolUse' }
        )
      },
      (ctx) => {
        seenToolResults.push(JSON.stringify(ctx.messages))
        return fauxAssistantMessage(
          [
            fauxToolCall(
              'bash',
              { command: 'node -e "console.log(\'bounded-ran\')" && npm run dev', timeout: 15 },
              { id: 'b3' }
            ),
          ],
          { stopReason: 'toolUse' }
        )
      },
      (ctx) => {
        seenToolResults.push(JSON.stringify(ctx.messages))
        return fauxAssistantMessage([fauxText('done')])
      },
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    const modelRef = { provider: faux.getModel().provider, modelId: faux.getModel().id }

    const harness = await openMultiDurableHarness({
      storage: new MemoryStorage(),
      models,
      useLocalDaemon: false,
      codemode: false,
      subagents: false,
    })
    try {
      const conv = await harness.createConversation({ cwd: ws, model: modelRef })
      const started = Date.now()
      await harness.prompt(conv.conversationId, 'check server guard', 'req-guard')
      expect(Date.now() - started).toBeLessThan(10_000)
      expect(seenToolResults[0]).toContain('Blocked foreground server/watcher command')
      expect(seenToolResults[1]).toContain('override-ran')
      expect(seenToolResults[2]).toContain('bounded-ran')
    } finally {
      await harness.close()
      fs.rmSync(ws, { recursive: true, force: true })
    }
  })
})
