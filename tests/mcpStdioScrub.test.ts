import { describe, expect, it } from 'vitest'
import { scrubStdioCommand } from '../src/lib/mcpStdioScrub'

describe('scrubStdioCommand', () => {
  it('redacts simple env assignments, query params, and secret key naming variants', () => {
    expect(scrubStdioCommand('npx', ['--env=TOKEN=abc'])).toBe('npx --env=TOKEN=[REDACTED]')
    expect(scrubStdioCommand('npx', ['--env=PASSWORD="my secret"'])).toBe(
      'npx --env=PASSWORD=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ["--env=PASSWORD='my secret'"])).toBe(
      'npx --env=PASSWORD=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['AUTHORIZATION="Bearer secret123" PASSWORD="abc"'])).toBe(
      'npx AUTHORIZATION=[REDACTED] PASSWORD=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ["AUTHORIZATION='Bearer secret123' TOKEN='my-secret'"])).toBe(
      'npx AUTHORIZATION=[REDACTED] TOKEN=[REDACTED]'
    )
    expect(
      scrubStdioCommand('npx', [
        'AUTHORIZATION="Authorization: Bearer secret123" PASSWORD="supersecret"',
      ])
    ).toBe('npx AUTHORIZATION=[REDACTED] PASSWORD=[REDACTED]')
    expect(
      scrubStdioCommand('npx', ["AUTHORIZATION='Auth: Bearer secret123' TOKEN='supersecret'"])
    ).toBe('npx AUTHORIZATION=[REDACTED] TOKEN=[REDACTED]')
    expect(scrubStdioCommand('npx', ['--url=https://example.com?token=abc'])).toBe(
      'npx --url=https://example.com?token=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['URL=https://example.com?token=abc'])).toBe(
      'npx URL=https://example.com?token=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['a=TOKEN=abc'])).toBe('npx a=TOKEN=[REDACTED]')
    expect(scrubStdioCommand('npx', ['TOKEN="a=b"'])).toBe('npx TOKEN=[REDACTED]')
    expect(scrubStdioCommand('npx', ['AWS_ACCESS_KEY_ID=AKIA1234567890'])).toBe(
      'npx AWS_ACCESS_KEY_ID=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['PRIVATE_KEY_B64=abc123'])).toBe(
      'npx PRIVATE_KEY_B64=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['KEY_NAME=abc123'])).toBe('npx KEY_NAME=[REDACTED]')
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
    expect(scrubStdioCommand('npx', ['AWS_KEYID2=s9'])).toBe('npx AWS_KEYID2=[REDACTED]')
    expect(scrubStdioCommand('npx', ['KEYId2=s9'])).toBe('npx KEYId2=[REDACTED]')
    expect(scrubStdioCommand('npx', ['KeyId=s3'])).toBe('npx KeyId=[REDACTED]')
    expect(scrubStdioCommand('npx', ['_keyId=s4'])).toBe('npx _keyId=[REDACTED]')
  })

  it('fails closed on complex, escaped, unclosed, Windows, and POSIX-quoted secrets or Bearer tokens', () => {
    const failClosedCases = [
      'PASSWORD="my secret',
      'AUTHORIZATION="Bearer \\"secret123\\""',
      "PASSWORD='foo\\' API_KEY='supersecret'",
      'SECRET_DIR="C:\\secrets\\" API_KEY="supersecret"',
      "sh -c 'TOKEN=Bearer '\\''my secret'\\'''",
      'TOKEN=Bearer \\"my secret\\"',
      'AUTHORIZATION=Bearer "secret123"',
      "AUTHORIZATION=Bearer 'secret123'",
      'TOKEN=Bearer "my secret"',
      'TOKEN=Bearer abc',
      'Bearer "mysecret"',
      'Bearer "my secret',
      '{"headers":{"Authorization":"Bearer \\"my secret\\""}}',
      'Bearer "Bearer s1 s2" Bearer "my secret"',
      'FOO="Bearer ""Bearer " Bearer "s1 s2"',
      "FOO=bar'bearer ' Bearer 's1 s2'",
      "sh -c 'echo it'\\''s && curl -H \"Authorization: Bearer '\\''my secret'\\''\"'",
      "--note=I'm Bearer 'my secret'",
      "--note=DON'T Bearer 'my secret'",
      'FOO="C:\\bar\\" X="a" Bearer "secret"',
      'AUTHORIZATION=Authorization:Bearer secret123',
      '--env=AUTH=Authorization:Bearer secret123',
      'TOKEN=x,Bearer secret123',
      'TOKEN=foo/Bearer secret123',
      'TOKEN=foo"Bearer "s1',
      'TOKEN="Bearer "s1',
      'TOKEN="foo Bearer "s1',
      'AUTHORIZATION="Authorization: Bearer "secret123',
      'AUTHORIZATION="Bearer" secret123',
      'AUTHORIZATION=Bearer" secret123"',
      'PASSWORD="foo"bar_secret',
      'TOKEN="Bearer " secret123',
      'AUTHORIZATION="Authorization: Bearer " secret123',
      'AUTHORIZATION="Bearer " "secret123"',
      'TOKEN="Bearer\t" secret123',
      'TOKEN="Bearer\'" secret123',
      'AUTHORIZATION=Bearer\\ secret123',
      'AUTHORIZATION=Bearer"" secret123',
      "AUTHORIZATION=Bearer'' secret123",
      'AUTHORIZATION=Bearer\\" secret123',
      'TOKEN=foo"Bearer"" secret123',
    ]
    for (const arg of failClosedCases) {
      const scrubbed = scrubStdioCommand('npx', [arg])
      expect(scrubbed).toContain('[REDACTED]')
      expect(scrubbed).not.toMatch(/secret|abc|s1|s2/)
    }

    expect(scrubStdioCommand('npx', ["PASSWORD='a'\"'\"'b'"])).toBe('npx PASSWORD=[REDACTED]')

    expect(
      scrubStdioCommand('npx', ['--header', 'Authorization: Bearer secret123', '--verbose'])
    ).toBe('npx --header Authorization: Bearer [REDACTED] --verbose')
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
    expect(scrubStdioCommand('sh', ['-c', 'mcp-server --token plain-secret'])).toBe(
      'sh -c [REDACTED]'
    )
    expect(scrubStdioCommand('bash', ['-lc', 'mcp-server --pat hunter2'])).toBe(
      'bash -lc [REDACTED]'
    )
    expect(scrubStdioCommand('node', ['-e', 'console.log(process.env.SECRET)'])).toBe(
      'node -e [REDACTED]'
    )
    expect(scrubStdioCommand('cmd', ['/c', 'mcp-server --token secret'])).toBe('cmd /c [REDACTED]')
    expect(scrubStdioCommand('cmd', ['/c', 'echo', 'hidden'])).toBe('cmd /c [REDACTED]')
    expect(scrubStdioCommand('pwsh', ['--command=mcp-server --token secret'])).toBe(
      'pwsh --command=[REDACTED]'
    )
    expect(scrubStdioCommand('pwsh', ['--Command=mcp-server --token hidden'])).toBe(
      'pwsh --Command=[REDACTED]'
    )
    expect(scrubStdioCommand('pwsh', ['-Command', 'mcp-server --token hidden'])).toBe(
      'pwsh -Command [REDACTED]'
    )
    expect(scrubStdioCommand('pwsh', ['-C', 'mcp-server --token hidden'])).toBe(
      'pwsh -C [REDACTED]'
    )
    expect(scrubStdioCommand('node', ['--EVAL=console.log(1)'])).toBe('node --EVAL=[REDACTED]')
    expect(scrubStdioCommand('npx', ['node --eval=process.env.API_KEY'])).toBe(
      'npx node --eval=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['pwsh --command="mcp-server --token hidden"'])).toBe(
      'npx pwsh --command=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['--verbose --token plain-val'])).toBe(
      'npx --verbose --token [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['-y --token plain-val'])).toBe('npx -y --token [REDACTED]')
    expect(scrubStdioCommand('npx', ['mcp-server --host localhost --flag --pat hunter2'])).toBe(
      'npx mcp-server --host localhost --flag --pat [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['-x -c "echo hidden"'])).toBe('npx -x -c [REDACTED]')
    expect(scrubStdioCommand('npx', ['--verbose -c "mcp-server --token hidden"'])).toBe(
      'npx --verbose -c [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['--foo --eval "console.log(1)"'])).toBe(
      'npx --foo --eval [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['--token "a" --verbose --pat s2'])).toBe(
      'npx --token [REDACTED] --verbose --pat [REDACTED]'
    )
    expect(scrubStdioCommand('tool', ['-file', 'config.json', '-name', 'my-server'])).toBe(
      'tool -file config.json -name my-server'
    )
    expect(scrubStdioCommand('tool', ['-mode', 'stdio', '-verbose', 'true'])).toBe(
      'tool -mode stdio -verbose true'
    )
    expect(scrubStdioCommand('tool', ['-src', './app', '--port', '3000'])).toBe(
      'tool -src ./app --port 3000'
    )
    expect(scrubStdioCommand('tool', ['-rc', './config.json'])).toBe('tool -rc ./config.json')
    expect(scrubStdioCommand('npx', ['mcp-server --token-file=mysecret'])).toBe(
      'npx mcp-server --token-file=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['mcp-server --auth-header=mysecret'])).toBe(
      'npx mcp-server --auth-header=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['mcp-server --api-key-val=mysecret'])).toBe(
      'npx mcp-server --api-key-val=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['mcp-server --key-id=mysecret'])).toBe(
      'npx mcp-server --key-id=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['mcp-server --pat-file=mysecret'])).toBe(
      'npx mcp-server --pat-file=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['--config=foo --auth-header=mysecret'])).toBe(
      'npx --config=foo --auth-header=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['mcp-server --auth-header="a b" --verbose'])).toBe(
      'npx mcp-server --auth-header=[REDACTED] --verbose'
    )
    expect(scrubStdioCommand('powershell', ['-enc', 'ZWNobyBzZWNyZXQ='])).toBe(
      'powershell -enc [REDACTED]'
    )
    expect(scrubStdioCommand('sh', ['-ce', 'echo mysecret'])).toBe('sh -ce [REDACTED]')
    expect(scrubStdioCommand('sh', ['-xec', 'echo mysecret'])).toBe('sh -xec [REDACTED]')
    expect(scrubStdioCommand('cmd', ['/k', 'echo mysecret'])).toBe('cmd /k [REDACTED]')
    expect(scrubStdioCommand('cmd', ['/c"echo mysecret"'])).toBe('cmd /c[REDACTED]')
    expect(scrubStdioCommand('sh', ['-c"echo mysecret"'])).toBe('sh -c[REDACTED]')
    expect(scrubStdioCommand('node', ['-e"console.log(123)"'])).toBe('node -e[REDACTED]')
    expect(scrubStdioCommand('pwsh', ['-Command:Write-Host', 'mysecret'])).toBe(
      'pwsh -Command:[REDACTED]'
    )
    expect(scrubStdioCommand('pwsh', ['--command=echo', 'a', 'mysecret'])).toBe(
      'pwsh --command=[REDACTED]'
    )
    expect(scrubStdioCommand('node', ['--eval=console.log(1)', 'mysecret'])).toBe(
      'node --eval=[REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['mcp-server --token plain-secret'])).toBe(
      'npx mcp-server --token [REDACTED]'
    )
    expect(scrubStdioCommand('npx', ['--pat', 'hunter2'])).toBe('npx --pat [REDACTED]')
    expect(scrubStdioCommand('npx', ['GITHUB_PAT=hunter2'])).toBe('npx GITHUB_PAT=[REDACTED]')
    expect(
      scrubStdioCommand('npx', ['--path', '/tmp/a', '--pattern', 'foo', 'PATCH_LEVEL=1'])
    ).toBe('npx --path /tmp/a --pattern foo PATCH_LEVEL=1')
    expect(scrubStdioCommand('npx', ['--token=line1\nline2'])).toBe('npx --token=[REDACTED]')
    expect(scrubStdioCommand('npx', ['--monkey', 'banana'])).toBe('npx --monkey banana')
    expect(scrubStdioCommand('npx', ['--monkey=banana'])).toBe('npx --monkey=banana')
    expect(scrubStdioCommand('npx', ['MONKEY=banana'])).toBe('npx MONKEY=banana')
    expect(scrubStdioCommand('npx', ['monkey=banana'])).toBe('npx monkey=banana')
    expect(scrubStdioCommand('npx', ['turnkey=ok'])).toBe('npx turnkey=ok')
    expect(scrubStdioCommand('npx', ['keyboard=ok'])).toBe('npx keyboard=ok')
    expect(scrubStdioCommand('npx', ['keyword=ok'])).toBe('npx keyword=ok')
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
    scrubStdioCommand('npx', ['FOO="Bearer ""Bearer " ' + 'Bearer " " '.repeat(12_000)])
    scrubStdioCommand('npx', [' ' + '-'.repeat(20_000) + '!'])
    scrubStdioCommand('npx', ['--token '.repeat(10_000)])
    scrubStdioCommand('npx', ['A=x'.repeat(30_000)])
    expect(performance.now() - start).toBeLessThan(250)
  })
})
