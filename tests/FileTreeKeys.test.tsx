import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileTree } from '../src/components/git/FileTree'

describe('FileTree keyboard scope', () => {
  const deleteFile = vi.fn()

  beforeEach(() => {
    deleteFile.mockReset()
    deleteFile.mockResolvedValue({ trashed: false })
    vi.stubGlobal('openpi', {
      git: {
        getFileTree: vi.fn().mockResolvedValue({
          rootName: 'app',
          children: [
            { name: 'README.md', path: 'README.md', isDir: false },
            { name: 'notes.md', path: 'notes.md', isDir: false },
          ],
        }),
        onFileTreeChanged: () => () => {},
      },
      renameFile: vi.fn(),
      deleteFile,
      copyFile: vi.fn(),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const renderTree = async () => {
    const outside = document.createElement('button')
    document.body.append(outside)
    const view = render(() => <FileTree cwd="/ws/app" />)
    await waitFor(() => expect(view.getByText('README.md')).toBeTruthy())
    const row = view.getByTitle('README.md')
    fireEvent.click(row)
    return { ...view, row, outside }
  }

  it('ignores Delete, Backspace and F2 pressed outside the tree', async () => {
    const { outside, container } = await renderTree()
    for (const key of ['Delete', 'Backspace', 'F2']) fireEvent.keyDown(outside, { key })
    fireEvent.keyDown(document.body, { key: 'Backspace' })
    expect(deleteFile).not.toHaveBeenCalled()
    expect(container.querySelector('input')).toBeNull()
    outside.remove()
  })

  it('still asks to trash the selected file when Delete is pressed on a tree row', async () => {
    const { row, outside } = await renderTree()
    fireEvent.keyDown(row, { key: 'Delete' })
    await waitFor(() => expect(deleteFile).toHaveBeenCalledWith('README.md', '/ws/app'))
    outside.remove()
  })

  it('acts on the focused row, not the last clicked one', async () => {
    const { getByTitle, outside } = await renderTree()
    const notes = getByTitle('notes.md')
    fireEvent.focus(notes)
    fireEvent.keyDown(notes, { key: 'Delete' })
    await waitFor(() => expect(deleteFile).toHaveBeenCalledWith('notes.md', '/ws/app'))
    expect(deleteFile).not.toHaveBeenCalledWith('README.md', '/ws/app')
    outside.remove()
  })
})
