import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileTree } from '../src/components/git/FileTree'

describe('FileTree readOnly mode (Phase 9.2 SSH)', () => {
  const getFileTree = vi.fn()
  const renameFile = vi.fn()
  const deleteFile = vi.fn()
  const originalOpenpi = (window as unknown as { openpi?: unknown }).openpi

  beforeEach(() => {
    getFileTree.mockReset()
    renameFile.mockReset()
    deleteFile.mockReset()
    getFileTree.mockResolvedValue({
      rootName: 'app',
      children: [{ name: 'README.md', path: 'README.md', isDir: false }],
    })
    ;(window as unknown as { openpi: unknown }).openpi = {
      git: {
        getFileTree,
        onFileTreeChanged: () => () => {},
      },
      renameFile,
      deleteFile,
      copyFile: vi.fn(),
    }
  })

  afterEach(() => {
    ;(window as unknown as { openpi?: unknown }).openpi = originalOpenpi
  })

  it('renders remote files, supports click-to-preview & refresh, and disables mutations', async () => {
    const onFileClick = vi.fn()
    const { getByText, queryByTitle } = render(() => (
      <FileTree cwd="ssh://prod-box/srv/app" readOnly onFileClick={onFileClick} />
    ))

    await waitFor(() => {
      expect(getByText('README.md')).toBeTruthy()
    })
    expect(getByText('SSH · Read-only')).toBeTruthy()
    expect(queryByTitle('More actions')).toBeNull()

    fireEvent.click(getByText('README.md'))
    expect(onFileClick).toHaveBeenCalledWith('README.md')

    // Double-click, F2, and Delete must not trigger local rename/delete mutations.
    fireEvent.dblClick(getByText('README.md'))
    fireEvent.keyDown(window, { key: 'F2' })
    fireEvent.keyDown(window, { key: 'Delete' })
    expect(renameFile).not.toHaveBeenCalled()
    expect(deleteFile).not.toHaveBeenCalled()

    // Manual Refresh button reloads the remote tree on demand.
    fireEvent.click(getByText('Refresh'))
    await waitFor(() => {
      expect(getFileTree).toHaveBeenCalledTimes(2)
    })
  })
})
