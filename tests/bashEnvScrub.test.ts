import { describe, expect, it } from 'vitest'
import {
  DEFAULT_BASH_TIMEOUT_SEC,
  QUIET_GIT_SSH,
  quietSshEnv,
  serverLike,
} from '../electron/pi/durable/bashGuards'
import { createOpenPiCodingTools, scrubLocalBashEnv } from '../electron/pi/durable/codingTools'
import { withoutElectronOwnVars } from '../electron/services/envScrub'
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

  it('strips ONLY Electron OWN_VARS in PTY shell launch while preserving OPENPI_TERMINAL and user tokens', () => {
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
    process.env.ELECTRON_RUN_AS_NODE = '1'
    try {
      const launch = buildShellLaunchConfig('/bin/sh', process.cwd())
      expect(launch.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
      expect(launch.env.OPENPI_TERMINAL).toBe('1')
    } finally {
      if (prevRunAsNode === undefined) delete process.env.ELECTRON_RUN_AS_NODE
      else process.env.ELECTRON_RUN_AS_NODE = prevRunAsNode
    }
  })

  it('detects foreground servers, applies quietSshEnv, and preserves coding-tools contract', () => {
    expect(DEFAULT_BASH_TIMEOUT_SEC).toBe(900)
    expect(serverLike('npm run dev')).toBe('npm run dev')
    expect(serverLike('npx vite --port 5173')).toContain('vite')
    expect(serverLike('tail -f app.log')).toBe('tail -f app.log')
    expect(serverLike('npm run build')).toBeUndefined()
    expect(serverLike('vite build')).toBeUndefined()
    expect(serverLike('npm run dev &')).toBeUndefined()
    expect(serverLike('timeout 5 npm run dev')).toBeUndefined()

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
})
