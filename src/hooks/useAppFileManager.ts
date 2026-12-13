import { createSignal, onCleanup } from 'solid-js'
import type { FileLineComment, NewFileLineComment } from '../lib/fileLineComments'
import { formatFileLineCommentsPrompt } from '../lib/fileLineComments'
import type { GitChangedFile, GitFileDiff, SkillItem } from '../lib/ipc'
import { makeDiffPreviewTab } from '../lib/previewTabs'
import {
  BROWSER_ELEMENTS_MAX,
  formatBrowserElementsPrompt,
  type BrowserElementItem,
} from '../lib/browserElements'
import { buildFileContextBlocks, buildSkillContextBlocks } from '../lib/promptContext'
import { usePreviewTabs } from './usePreviewTabs'

interface UseAppFileManagerOptions {
  cwd: () => string
  input: () => string
  /** `text` bypasses the input signal — Solid 2 schedules out-of-scope writes. */
  send: (prefix?: string, text?: string) => void
  onTabActivated?: () => void
  onLastTabClosed?: () => void
}

export function useAppFileManager(options: UseAppFileManagerOptions) {
  const [attachedFiles, setAttachedFiles] = createSignal<string[]>([])
  const [lineComments, setLineComments] = createSignal<FileLineComment[]>([])
  const [browserElements, setBrowserElements] = createSignal<BrowserElementItem[]>([])
  const [loadedSkills, setLoadedSkills] = createSignal<SkillItem[]>([])
  const [hiddenModels, setHiddenModels] = createSignal<Set<string>>(new Set())
  const [diffFiles, setDiffFiles] = createSignal<GitChangedFile[]>([])
  const [diffIndex, setDiffIndex] = createSignal(0)
  const [commitDiffHash, setCommitDiffHash] = createSignal<string | null>(null)
  const [filePanelOpen, setFilePanelOpen] = createSignal(false)
  const [fileSearchOpen, setFileSearchOpen] = createSignal(false)
  const [fileFindOpen, setFileFindOpen] = createSignal(false)
  const [activeDiff, setActiveDiff] = createSignal<GitFileDiff | null>(null)

  const tabs = usePreviewTabs({
    onTabActivated: options.onTabActivated,
    onLastTabClosed: options.onLastTabClosed,
    onActiveDiffTabClosed: () => {
      setActiveDiff(null)
      setCommitDiffHash(null)
    },
  })

  const addAttachedFile = (relPath: string) => {
    setAttachedFiles((prev) => (prev.includes(relPath) ? prev : [...prev, relPath]))
  }

  const removeAttachedFile = (relPath: string) => {
    setAttachedFiles((prev) => prev.filter((p) => p !== relPath))
  }

  const addLineComment = (comment: NewFileLineComment) => {
    const id =
      globalThis.crypto?.randomUUID?.() ?? `${comment.path}:${comment.startLine}-${Date.now()}`
    setLineComments((prev) => [...prev, { ...comment, id }])
  }

  const removeLineComment = (id: string) => {
    setLineComments((prev) => prev.filter((comment) => comment.id !== id))
  }

  const removeBrowserElement = (id: string) => {
    setBrowserElements((prev) => prev.filter((el) => el.id !== id))
  }

  const offPickResult = window.openpi?.browser?.onBrowserPickResult((result) => {
    if (result.type !== 'picked') return
    const el: BrowserElementItem = {
      ...result.element,
      id: globalThis.crypto?.randomUUID?.() ?? `pick-${Date.now()}`,
    }
    setBrowserElements((prev) =>
      prev.some((e) => e.url === el.url && e.selector === el.selector && e.html === el.html)
        ? prev
        : [...prev, el].slice(-BROWSER_ELEMENTS_MAX)
    )
  })
  onCleanup(() => offPickResult?.())

  const addLoadedSkill = (skill: SkillItem) => {
    setLoadedSkills((prev) => (prev.some((s) => s.name === skill.name) ? prev : [...prev, skill]))
  }

  const removeLoadedSkill = (name: string) => {
    setLoadedSkills((prev) => prev.filter((s) => s.name !== name))
  }

  /** Gather and consume all pending context items into a prompt prefix. */
  const collectContextPrefix = async () => {
    let prefix = ''

    const skills = loadedSkills()
    if (skills.length > 0) {
      const skillReads = await Promise.all(
        skills.map((s) => window.openpi.readSkillFile(`${s.path}/SKILL.md`).catch(() => null))
      )
      const skillBlocks = buildSkillContextBlocks(skills, skillReads)
      if (skillBlocks.length > 0) {
        prefix = skillBlocks.join('\n\n')
      }
      setLoadedSkills([])
    }

    const files = attachedFiles()
    if (files.length > 0) {
      const reads = await Promise.all(files.map((p) => window.openpi.readFile(p).catch(() => null)))
      const filePrefix = buildFileContextBlocks(files, reads).join('\n\n')
      prefix = prefix ? `${prefix}\n\n${filePrefix}` : filePrefix
      setAttachedFiles([])
    }

    const comments = lineComments()
    if (comments.length > 0) {
      const commentsPrefix = formatFileLineCommentsPrompt(comments)
      prefix = prefix ? `${prefix}\n\n${commentsPrefix}` : commentsPrefix
      setLineComments([])
    }

    const elements = browserElements()
    if (elements.length > 0) {
      const elementsPrefix = formatBrowserElementsPrompt(elements)
      prefix = prefix ? `${prefix}\n\n${elementsPrefix}` : elementsPrefix
      setBrowserElements([])
    }

    return prefix
  }

  const handleSend = async () => {
    const hasContext =
      loadedSkills().length > 0 ||
      attachedFiles().length > 0 ||
      lineComments().length > 0 ||
      browserElements().length > 0
    if (!options.input().trim() && !hasContext) return
    options.send((await collectContextPrefix()) || undefined)
  }

  /** Send an explicit prompt (e.g. a review-bar action) through the same prefix pipeline. */
  const sendText = async (text: string) => {
    options.send((await collectContextPrefix()) || undefined, text)
  }

  const toggleHiddenModel = (key: string) => {
    setHiddenModels((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      void window.openpi.setPref('hidden_models', JSON.stringify([...next]))
      return next
    })
  }

  const openCommitDiff = (hash: string, path: string, allFiles: string[]) => {
    void window.openpi.git.getCommitDiff(hash, path, options.cwd()).then((diff) => {
      if (!diff) return
      const filesArray: GitChangedFile[] = allFiles.map((filePath) => ({
        path: filePath,
        status: 'M' as const,
        staged: false,
        added: 0,
        removed: 0,
      }))
      const index = allFiles.indexOf(path)
      setCommitDiffHash(hash)
      setActiveDiff(diff)
      setDiffFiles(filesArray)
      setDiffIndex(Math.max(0, index))
      tabs.selectPreviewTab(makeDiffPreviewTab())
    })
  }

  const navigateDiff = async (index: number) => {
    setDiffIndex(index)
    const file = diffFiles()[index]
    if (!file) return
    const hash = commitDiffHash()
    const diff = hash
      ? await window.openpi.git.getCommitDiff(hash, file.path, options.cwd())
      : await window.openpi.git.getDiff(file.path, options.cwd())
    if (diff) {
      setActiveDiff(diff)
      tabs.selectPreviewTab(makeDiffPreviewTab())
    }
  }

  const handleDiffOpen = (diff: GitFileDiff, files: GitChangedFile[], index: number) => {
    setActiveDiff(diff)
    setDiffFiles(files)
    setDiffIndex(index)
    tabs.selectPreviewTab(makeDiffPreviewTab())
  }

  return {
    // state
    attachedFiles,
    lineComments,
    browserElements,
    loadedSkills,
    hiddenModels,
    openFiles: tabs.openFiles,
    activeFileIdx: tabs.activeFileIdx,
    diffFiles,
    diffIndex,
    commitDiffHash,
    activeDiff,
    filePanelOpen,
    fileSearchOpen,
    fileFindOpen,
    // setters
    setAttachedFiles,
    setLineComments,
    setLoadedSkills,
    setHiddenModels,
    setOpenFiles: tabs.setOpenFiles,
    setActiveFileIdx: tabs.setActiveFileIdx,
    setDiffFiles,
    setDiffIndex,
    setCommitDiffHash,
    setActiveDiff,
    setFilePanelOpen,
    setFileSearchOpen,
    setFileFindOpen,
    // handlers
    openFile: tabs.openFile,
    openFilesTab: tabs.openFilesTab,
    openFilesView: tabs.openFilesView,
    openReviewTab: tabs.openReviewTab,
    openHistoryTab: tabs.openHistoryTab,
    openNewTab: tabs.openNewTab,
    openSideQuestionTab: tabs.openSideQuestionTab,
    openBrowserTab: tabs.openBrowserTab,
    openSubagentTab: tabs.openSubagentTab,
    closeTabById: tabs.closeTabById,
    closeFile: tabs.closeFile,
    closeDeletedFilePreviews: tabs.closeDeletedFilePreviews,
    renameFileInPreviews: tabs.renameFileInPreviews,
    addAttachedFile,
    removeAttachedFile,
    addLineComment,
    removeLineComment,
    removeBrowserElement,
    addLoadedSkill,
    removeLoadedSkill,
    handleSend,
    sendText,
    toggleHiddenModel,
    openCommitDiff,
    navigateDiff,
    handleDiffOpen,
  }
}
