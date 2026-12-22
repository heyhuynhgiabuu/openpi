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
    expect(scrubStdioCommand('npx', ['PASSWORD="my secret'])).toBe('npx PASSWORD=[REDACTED]')
    expect(scrubStdioCommand('npx', ['AUTHORIZATION="Bearer secret123" PASSWORD="abc"'])).toBe(
      'npx AUTHORIZATION=[REDACTED] PASSWORD=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ["AUTHORIZATION='Bearer secret123' TOKEN='my-secret'"])).toBe(
      'npx AUTHORIZATION=[REDACTED] TOKEN=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['AUTHORIZATION=Bearer "secret123"'])).toBe(
      'npx AUTHORIZATION=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ["AUTHORIZATION=Bearer 'secret123'"])).toBe(
      'npx AUTHORIZATION=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['TOKEN=Bearer "my secret"'])).toBe('npx TOKEN=[REDACTED]')
    expect(scrubStdioCommand('npx', ['--header=Authorization: Bearer "mysecret"'])).toBe(
      'npx --header=Authorization: Bearer [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ["Authorization: Bearer 'mysecret'"])).toBe(
      'npx Authorization: Bearer [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['Bearer "mysecret"'])).toBe('npx Bearer [REDACTED]')
    expect(scrubStdioCommand('npx', ['Bearer "my secret'])).toBe('npx Bearer [REDACTED]')
    expect(scrubStdioCommand('npx', ['AUTHORIZATION="Bearer \\"secret123\\""'])).toBe(
      'npx AUTHORIZATION=[REDACTED]'
    )
    expect(
      scrubStdioCommand('npx', ['{"headers":{"Authorization":"Bearer \\"secret123\\""}}'])
    ).toBe('npx {"headers":{"Authorization":"Bearer [REDACTED]"}}')
    expect(scrubStdioCommand('npx', ["Bearer tok'en"])).toBe('npx Bearer [REDACTED]')
    expect(scrubStdioCommand('npx', ['--header=X-Auth: Bearer tok"en'])).toBe(
      'npx --header=X-Auth: Bearer [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['HEADER="Bearer foo\'bar"'])).toBe(
      'npx HEADER="Bearer [REDACTED]"'
    )
    expect(scrubStdioCommand('npx', ['TOKEN=Bearer abc'])).toBe('npx TOKEN=[REDACTED]')
    expect(scrubStdioCommand('npx', ['privateKey=s1'])).toBe('npx privateKey=[REDACTED]')
    expect(scrubStdioCommand('npx', ['accessKey=s2'])).toBe('npx accessKey=[REDACTED]')
    expect(scrubStdioCommand('npx', ['signingKey=s3'])).toBe('npx signingKey=[REDACTED]')
    expect(scrubStdioCommand('npx', ['--config=accessKey=s4'])).toBe(
      'npx --config=accessKey=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['accessKeyId=s5'])).toBe('npx accessKeyId=[REDACTED]')
    expect(scrubStdioCommand('npx', ['sshKey2=s6'])).toBe('npx sshKey2=[REDACTED]')
    expect(scrubStdioCommand('npx', ['SSHKey=s8'])).toBe('npx SSHKey=[REDACTED]')
    expect(scrubStdioCommand('npx', ['keyId=s11'])).toBe('npx keyId=[REDACTED]')
    expect(scrubStdioCommand('npx', ['key2=s1'])).toBe('npx key2=[REDACTED]')
    expect(scrubStdioCommand('npx', ['KEY2=s2'])).toBe('npx KEY2=[REDACTED]')
    expect(scrubStdioCommand('npx', ['SSH_KEY2=s9'])).toBe('npx SSH_KEY2=[REDACTED]')
    expect(scrubStdioCommand('npx', ['PRIVATE_KEY2=s9'])).toBe('npx PRIVATE_KEY2=[REDACTED]')
    expect(scrubStdioCommand('npx', ['SIGNING_KEY2=s9'])).toBe('npx SIGNING_KEY2=[REDACTED]')
    expect(scrubStdioCommand('npx', ['KEYID=s9'])).toBe('npx KEYID=[REDACTED]')
    expect(scrubStdioCommand('npx', ['KEYId=s9'])).toBe('npx KEYId=[REDACTED]')
    expect(scrubStdioCommand('npx', ['SSH_KEYID=s9'])).toBe('npx SSH_KEYID=[REDACTED]')
    expect(scrubStdioCommand('npx', ['KeyId=s3'])).toBe('npx KeyId=[REDACTED]')
    expect(scrubStdioCommand('npx', ['_keyId=s4'])).toBe('npx _keyId=[REDACTED]')
    expect(scrubStdioCommand('npx', ['FOO="Bearer " X="a b " Bearer "secret1"'])).toBe(
      'npx FOO="Bearer " X="a b " Bearer [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['FOO="Bearer " X="a b " Bearer "s1 s2"'])).toBe(
      'npx FOO="Bearer " X="a b " Bearer [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ["FOO='Bearer ' X='a b ' Bearer 'secret1'"])).toBe(
      "npx FOO='Bearer ' X='a b ' Bearer [REDACTED]"
    )
    expect(
      scrubStdioCommand('npx', ['sh -c \'curl -H "Authorization: Bearer \\"my secret\\""\''])
    ).toBe('npx sh -c \'curl -H "Authorization: Bearer [REDACTED]"\'')
    expect(scrubStdioCommand('npx', ["HEADER='Bearer \\\"foo\\'PASSWORD='supersecret'"])).toBe(
      "npx HEADER='Bearer [REDACTED]'PASSWORD=[REDACTED]"
    )
    expect(scrubStdioCommand('npx', ['FOO="Bearer ""Bearer " Bearer "s1 s2"'])).toBe(
      'npx FOO="Bearer ""Bearer " Bearer [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['cmd "Bearer ""Bearer " Bearer "s1 s2"'])).toBe(
      'npx cmd "Bearer ""Bearer " Bearer [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['FOO=+"Bearer " Bearer "s1 s2"'])).toBe(
      'npx FOO=+"Bearer " Bearer [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['FOO=bar"Bearer " Bearer "s1 s2"'])).toBe(
      'npx FOO=bar"Bearer " Bearer [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ["FOO='a''Bearer ' Bearer 's1 s2'"])).toBe(
      "npx FOO='a''Bearer ' Bearer [REDACTED]"
    )
    expect(scrubStdioCommand('npx', ["FOO=bar'Bearer ' Bearer 's1 s2'"])).toBe(
      "npx FOO=bar'Bearer ' Bearer [REDACTED]"
    )
    expect(scrubStdioCommand('npx', ["FOO=bar'bearer ' Bearer 's1 s2'"])).toBe(
      "npx FOO=bar'bearer ' Bearer [REDACTED]"
    )
    expect(scrubStdioCommand('npx', ["--note=it's Bearer 'secret123'"])).toBe(
      "npx --note=it's Bearer [REDACTED]"
    )
    expect(
      scrubStdioCommand('npx', ["sh -c 'curl -H \"Authorization: Bearer '\\''my secret'\\''\"'"])
    ).toBe('npx sh -c \'curl -H "Authorization: Bearer [REDACTED]"\'')
    expect(scrubStdioCommand('npx', ['AWS_KEYID2=s9'])).toBe('npx AWS_KEYID2=[REDACTED]')
    expect(scrubStdioCommand('npx', ['KEYId2=s9'])).toBe('npx KEYId2=[REDACTED]')
    expect(scrubStdioCommand('npx', ['\'Bearer \\"foo\\\\"bar\''])).toBe("npx 'Bearer [REDACTED]'")
    expect(
      scrubStdioCommand('npx', ['sh -c \'curl -H "Authorization: Bearer \\"foo\\\\\\"bar\\""\''])
    ).toBe('npx sh -c \'curl -H "Authorization: Bearer [REDACTED]"\'')
    expect(scrubStdioCommand('npx', ['keyboard=ok'])).toBe('npx keyboard=ok')
    expect(scrubStdioCommand('npx', ['keyword=ok'])).toBe('npx keyword=ok')
    expect(scrubStdioCommand('npx', ["PASSWORD='foo\\' API_KEY='supersecret'"])).toBe(
      'npx PASSWORD=[REDACTED] API_KEY=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ["Bearer 'foo\\' Bearer 'supersecret'"])).toBe(
      'npx Bearer [REDACTED] Bearer [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ["Bearer 'foo\\' PASSWORD='supersecret'"])).toBe(
      'npx Bearer [REDACTED] PASSWORD=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ["PASSWORD='foo\\' --token='supersecret'"])).toBe(
      'npx PASSWORD=[REDACTED] --token=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ["HEADER='Bearer foo\\'PASSWORD='supersecret'"])).toBe(
      "npx HEADER='Bearer [REDACTED]'PASSWORD=[REDACTED]"
    )
    expect(scrubStdioCommand('npx', ["Bearer 'foo\\'PASSWORD='supersecret'"])).toBe(
      'npx Bearer [REDACTED]PASSWORD=[REDACTED]'
    )
    expect(
      scrubStdioCommand('npx', [
        'AUTHORIZATION="Authorization: Bearer secret123" PASSWORD="supersecret"',
      ])
    ).toBe('npx AUTHORIZATION=[REDACTED] PASSWORD=[REDACTED]')
    expect(
      scrubStdioCommand('npx', ["AUTHORIZATION='Auth: Bearer secret123' TOKEN='supersecret'"])
    ).toBe('npx AUTHORIZATION=[REDACTED] TOKEN=[REDACTED]')
    expect(scrubStdioCommand('npx', ['TOKEN="X-Auth: Bearer s1" PASSWORD="supersecret"'])).toBe(
      'npx TOKEN=[REDACTED] PASSWORD=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ["--note=it's Bearer secret123"])).toBe(
      "npx --note=it's Bearer [REDACTED]"
    )
    expect(
      scrubStdioCommand('npx', ['{"headers":{"Authorization":"Bearer \\"my secret\\""}}'])
    ).toBe('npx {"headers":{"Authorization":"Bearer [REDACTED]"}}')
    expect(scrubStdioCommand('npx', ['HEADER="Bearer \\"my secret\\""'])).toBe(
      'npx HEADER="Bearer [REDACTED]"'
    )
    expect(scrubStdioCommand('npx', ['Bearer \\"my secret\\"'])).toBe('npx Bearer [REDACTED]')
    expect(scrubStdioCommand('npx', ['HEADER="Bearer \\"unclosed" PASSWORD="abc"'])).toBe(
      'npx HEADER="Bearer [REDACTED]" PASSWORD=[REDACTED]'
    )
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
    scrubStdioCommand('npx', ['Bearer "' + 'x'.repeat(20_000)])
    scrubStdioCommand('npx', ['Bearer ' + 'a '.repeat(20_000)])
    scrubStdioCommand('npx', ['FOO="Bearer " ' + 'Bearer " " '.repeat(12_000)])
    scrubStdioCommand('npx', ['FOO="Bearer ""Bearer " ' + 'Bearer " " '.repeat(12_000)])
    scrubStdioCommand('npx', ['A=x'.repeat(30_000)])
    expect(performance.now() - start).toBeLessThan(250)
  })
})
