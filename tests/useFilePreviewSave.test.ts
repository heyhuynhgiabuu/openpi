import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useFilePreviewSave } from '../src/hooks/useFilePreviewSave'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const globals = globalThis as Record<string, unknown>
const savedWindow = globals.window

afterEach(() => {
  globals.window = savedWindow
})

function setup(bridge: { writeFile: unknown; formatFile?: unknown }) {
  globals.window = { openpi: bridge }
  return createRoot((dispose) => {
    const [content, setContent] = createSignal<string | null>('old')
    const [editBuffer, setEditBuffer] = createSignal('old')
    const save = useFilePreviewSave({
      cwd: () => '/ws',
      normalizedPath: () => 'a.ts',
      readOnly: () => false,
      isImage: () => false,
      truncated: () => false,
      isDirty: () => content() !== editBuffer(),
      content,
      setContent,
      editBuffer,
      setEditBuffer,
    })
    return { save, content, editBuffer, setEditBuffer, dispose }
  })
}

describe('useFilePreviewSave', () => {
  it('keeps text typed during a save dirty instead of marking it saved', async () => {
    const write = deferred<void>()
    const writeFile = vi.fn(() => write.promise)
    const h = setup({ writeFile })
    h.setEditBuffer('saved text')
    flush()

    const saving = h.save.handleSave()
    h.setEditBuffer('saved text + typed during save')
    flush()
    write.resolve()
    await saving
    flush()

    expect(writeFile).toHaveBeenCalledWith('a.ts', 'saved text', '/ws')
    expect(h.content()).toBe('saved text')
    expect(h.editBuffer()).toBe('saved text + typed during save')
    h.dispose()
  })

  it('format-on-save does not overwrite text typed while formatting', async () => {
    const format = deferred<string>()
    const h = setup({
      writeFile: vi.fn(async () => undefined),
      formatFile: vi.fn(() => format.promise),
    })
    h.save.setFormatOnSave(true)
    h.setEditBuffer('const a=1')
    flush()

    const saving = h.save.handleSave()
    await Promise.resolve()
    await Promise.resolve()
    h.setEditBuffer('const a=1\nconst b')
    flush()
    format.resolve('const a = 1\n')
    await saving
    flush()

    // Disk now holds the formatted text; the user's newer typing stays in the buffer, dirty.
    expect(h.content()).toBe('const a = 1\n')
    expect(h.editBuffer()).toBe('const a=1\nconst b')
    h.dispose()
  })

  it('format-on-save replaces an unchanged buffer with the formatted text', async () => {
    const h = setup({
      writeFile: vi.fn(async () => undefined),
      formatFile: vi.fn(async () => 'const a = 1\n'),
    })
    h.save.setFormatOnSave(true)
    h.setEditBuffer('const a=1')
    flush()
    await h.save.handleSave()
    flush()
    expect(h.content()).toBe('const a = 1\n')
    expect(h.editBuffer()).toBe('const a = 1\n')
    h.dispose()
  })
})
