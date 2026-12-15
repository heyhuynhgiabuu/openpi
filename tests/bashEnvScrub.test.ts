import { describe, expect, it } from 'vitest'
import { createOpenPiCodingTools, scrubLocalBashEnv } from '../electron/pi/durable/codingTools'

describe('codingTools — local bash env scrubbing', () => {
  it('strips sensitive credential and OPENPI_* env vars while keeping shell essentials', () => {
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
  })

  it('preserves exact coding-tools extension name and tool ordering', () => {
    const ext = createOpenPiCodingTools()
    expect(ext.name).toBe('coding-tools')
    expect(ext.tools?.map((t) => t.name)).toEqual(['read', 'write', 'edit', 'bash'])
  })
})
