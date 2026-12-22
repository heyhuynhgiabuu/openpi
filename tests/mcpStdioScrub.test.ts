import { describe, expect, it } from 'vitest'
import { scrubStdioCommand } from '../src/lib/mcpStdioScrub'

describe('scrubStdioCommand', () => {
  it('redacts nested secret assignments, query params, and non-suffix KEY env names', () => {
    expect(scrubStdioCommand('npx', ['--env=TOKEN=abc'])).toBe('npx --env=TOKEN=[REDACTED]')
    expect(scrubStdioCommand('npx', ['--env=PASSWORD="my secret"'])).toBe(
      'npx --env=PASSWORD=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ["--env=PASSWORD='my secret'"])).toBe(
      'npx --env=PASSWORD=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['PASSWORD="my secret'])).toBe('npx PASSWORD=[REDACTED] secret')
    expect(scrubStdioCommand('npx', ['AUTHORIZATION="Bearer secret123" PASSWORD="abc"'])).toBe(
      'npx AUTHORIZATION=[REDACTED] PASSWORD=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ["AUTHORIZATION='Bearer secret123' TOKEN='my-secret'"])).toBe(
      'npx AUTHORIZATION=[REDACTED] TOKEN=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['TOKEN=Bearer abc'])).toBe('npx TOKEN=[REDACTED] [REDACTED]')
    expect(scrubStdioCommand('npx', ['privateKey=s1'])).toBe('npx privateKey=[REDACTED]')
    expect(scrubStdioCommand('npx', ['accessKey=s2'])).toBe('npx accessKey=[REDACTED]')
    expect(scrubStdioCommand('npx', ['signingKey=s3'])).toBe('npx signingKey=[REDACTED]')
    expect(scrubStdioCommand('npx', ['--config=accessKey=s4'])).toBe(
      'npx --config=accessKey=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['accessKeyId=s5'])).toBe('npx accessKeyId=[REDACTED]')
    expect(scrubStdioCommand('npx', ['monkey=banana'])).toBe('npx monkey=banana')
    expect(scrubStdioCommand('npx', ['turnkey=ok'])).toBe('npx turnkey=ok')
    expect(scrubStdioCommand('npx', ['--config=API_KEY=shortsecret'])).toBe(
      'npx --config=API_KEY=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['--url=https://example.com?token=abc'])).toBe(
      'npx --url=https://example.com?token=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['URL=https://example.com?token=abc'])).toBe(
      'npx URL=https://example.com?token=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['a=TOKEN=abc'])).toBe('npx a=TOKEN=[REDACTED]')
    expect(scrubStdioCommand('npx', ['AWS_ACCESS_KEY_ID=AKIA1234567890'])).toBe(
      'npx AWS_ACCESS_KEY_ID=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['PRIVATE_KEY_B64=abc123'])).toBe(
      'npx PRIVATE_KEY_B64=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['KEY_NAME=abc123'])).toBe('npx KEY_NAME=[REDACTED]')
    expect(scrubStdioCommand('npx', ['TOKEN="a=b"'])).toBe('npx TOKEN=[REDACTED]')
  })

  it('redacts secret flag forms and multiline values while preserving non-secret keys', () => {
    expect(scrubStdioCommand('npx', ['--auth-key', 'k1'])).toBe('npx --auth-key [REDACTED]')
    expect(scrubStdioCommand('npx', ['--private-key', 'k2'])).toBe('npx --private-key [REDACTED]')
    expect(scrubStdioCommand('npx', ['--key', 'k3'])).toBe('npx --key [REDACTED]')
    expect(scrubStdioCommand('npx', ['-key', 'k4'])).toBe('npx -key [REDACTED]')
    expect(scrubStdioCommand('npx', ['--aws-access-key-id=AKIA999'])).toBe(
      'npx --aws-access-key-id=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['--github-token', 'secret999'])).toBe(
      'npx --github-token [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['--github-token=secret999'])).toBe(
      'npx --github-token=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['--token=line1\nline2'])).toBe('npx --token=[REDACTED]')
    expect(scrubStdioCommand('npx', ['--monkey', 'banana'])).toBe('npx --monkey banana')
    expect(scrubStdioCommand('npx', ['--monkey=banana'])).toBe('npx --monkey=banana')
    expect(scrubStdioCommand('npx', ['MONKEY=banana'])).toBe('npx MONKEY=banana')
    expect(scrubStdioCommand('npx', ['TOKEN='])).toBe('npx TOKEN=')
  })

  it('completes quickly on adversarial large inputs (no quadratic backtracking)', () => {
    const start = performance.now()
    scrubStdioCommand('npx', Array(200).fill(`--${'token'.repeat(799)}!`))
    scrubStdioCommand('npx', [`--${'token'.repeat(20_000)}!`])
    scrubStdioCommand('npx', ['TOKEN="x'.repeat(12_000)])
    scrubStdioCommand('npx', ['TOKEN="a ' + 'PASSWORD=b '.repeat(12_000)])
    scrubStdioCommand('npx', ['A=x'.repeat(30_000)])
    expect(performance.now() - start).toBeLessThan(250)
  })
})
