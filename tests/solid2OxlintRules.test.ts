import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const tmpDirs: string[] = []
const repoRoot = path.resolve(import.meta.dirname, '..')
const oxlintScript = path.join(repoRoot, 'node_modules', 'oxlint', 'bin', 'oxlint')

function lintFixture(code: string, ext: '.ts' | '.tsx' = '.tsx'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-solid2-lint-'))
  tmpDirs.push(dir)
  const filePath = path.join(dir, `fixture${ext}`)
  fs.writeFileSync(filePath, code, 'utf-8')
  try {
    return execFileSync(
      process.execPath,
      [oxlintScript, '-c', path.join(repoRoot, 'oxlint.config.ts'), filePath],
      {
        cwd: repoRoot,
        encoding: 'utf-8',
        stdio: 'pipe',
      }
    )
  } catch (err: unknown) {
    if (typeof err === 'object' && err !== null) {
      const stdout = 'stdout' in err && typeof err.stdout === 'string' ? err.stdout : ''
      const stderr = 'stderr' in err && typeof err.stderr === 'string' ? err.stderr : ''
      return `${stdout}\n${stderr}`
    }
    return String(err)
  }
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('solid2 Oxlint guardrails', () => {
  it('flags reactive writes inside onCleanup and allows plain resource cleanup', () => {
    const bad = lintFixture(`
      import { createSignal, onCleanup } from 'solid-js'
      export function Demo(props: { handlers: { onInstance?: (v: null) => void } }) {
        const [, setValue] = createSignal<string | null>(null)
        onCleanup(() => {
          setValue(null)
          props.handlers.onInstance?.(null)
        })
        return <div />
      }
    `)
    expect(bad).toContain('solid2(no-reactive-write-in-cleanup)')

    const good = lintFixture(`
      import { onCleanup } from 'solid-js'
      export function Demo() {
        const timer = setTimeout(() => {}, 10)
        onCleanup(() => clearTimeout(timer))
        return <div />
      }
    `)
    expect(good).not.toContain('solid2(no-reactive-write-in-cleanup)')
  })

  it('flags synchronous read+write of same signal in createTrackedEffect unless untracked', () => {
    const bad = lintFixture(`
      import { createSignal, createTrackedEffect } from 'solid-js'
      export function Demo() {
        const [html, setHtml] = createSignal('')
        createTrackedEffect(() => {
          if (!html()) setHtml('<p>ok</p>')
        })
        return <div />
      }
    `)
    expect(bad).toContain('solid2(no-effect-self-write)')

    const good = lintFixture(`
      import { createSignal, createTrackedEffect, untrack } from 'solid-js'
      export function Demo() {
        const [html, setHtml] = createSignal('')
        createTrackedEffect(() => {
          if (!untrack(html)) setHtml('<p>ok</p>')
        })
        return <div />
      }
    `)
    expect(good).not.toContain('solid2(no-effect-self-write)')
  })

  it('flags unhandled .then() promise chains that write signals in effects', () => {
    const bad = lintFixture(`
      import { createSignal, createTrackedEffect } from 'solid-js'
      export function Demo(props: { load: () => Promise<string> }) {
        const [, setText] = createSignal('')
        createTrackedEffect(() => {
          void props.load().then((v) => setText(v))
        })
        return <div />
      }
    `)
    expect(bad).toContain('solid2(no-unhandled-effect-promise)')

    const good = lintFixture(`
      import { createSignal, createTrackedEffect } from 'solid-js'
      export function Demo(props: { load: () => Promise<string> }) {
        const [, setText] = createSignal('')
        createTrackedEffect(() => {
          void props.load().then((v) => setText(v)).finally(() => {}).catch(() => setText(''))
        })
        return <div />
      }
    `)
    expect(good).not.toContain('solid2(no-unhandled-effect-promise)')

    const finallyOnly = lintFixture(`
      import { createSignal, createTrackedEffect } from 'solid-js'
      export function Demo(props: { load: () => Promise<string> }) {
        const [, setText] = createSignal('')
        createTrackedEffect(() => {
          void props.load().then((v) => setText(v)).finally(() => setText(''))
        })
        return <div />
      }
    `)
    expect(finallyOnly).toContain('solid2(no-unhandled-effect-promise)')
  })

  it('flags destructured props in PascalCase JSX components', () => {
    const bad = lintFixture(`
      export function Card({ title }: { title: string }) {
        return <div>{title}</div>
      }
    `)
    expect(bad).toContain('solid2(no-destructured-props)')

    const good = lintFixture(`
      export function Card(props: { title: string }) {
        return <div>{props.title}</div>
      }
    `)
    expect(good).not.toContain('solid2(no-destructured-props)')
  })

  it('flags flush() and reactive primitive creation inside effect callbacks', () => {
    const bad = lintFixture(`
      import { createSignal, createTrackedEffect, flush } from 'solid-js'
      export function Demo() {
        createTrackedEffect(() => {
          flush()
          createSignal(1)
        })
        return <div />
      }
    `)
    expect(bad).toContain('solid2(no-primitive-or-flush-in-effect)')
  })

  it('flags reactive logical/ternary expressions directly on custom component JSX props', () => {
    const bad = lintFixture(`
      import { createSignal } from 'solid-js'
      function Child(_props: { open: boolean }) {
        return <div />
      }
      export function Parent() {
        const [a] = createSignal(true)
        const [b] = createSignal(false)
        return <Child open={a() && b()} />
      }
    `)
    expect(bad).toContain('solid2(no-logical-jsx-component-prop)')

    const good = lintFixture(`
      import { createMemo, createSignal, Show } from 'solid-js'
      function Child(_props: { open: boolean }) {
        return <div />
      }
      export function Parent() {
        const [a] = createSignal(true)
        const [b] = createSignal(false)
        const isOpen = createMemo(() => a() && b())
        return (
          <Show when={a() && b()}>
            <Child open={isOpen()} />
          </Show>
        )
      }
    `)
    expect(good).not.toContain('solid2(no-logical-jsx-component-prop)')
  })
})
