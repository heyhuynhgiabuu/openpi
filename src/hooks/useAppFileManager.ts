import { createSignal } from 'solid-js'
import type { FileLineComment, NewFileLineComment } from '../lib/fileLineComments'
import { formatFileLineCommentsPrompt } from '../lib/fileLineComments'
import type { GitChangedFile, GitFileDiff, PromptImage, SkillItem } from '../lib/ipc'
import { makeDiffPreviewTab } from '../lib/previewTabs'
import { useBrowserContext } from './useBrowserContext'
import { useImageAttachments } from './useImageAttachments'
import { buildFileContextBlocks, buildSkillContextBlocks } from '../lib/promptContext'
import {
  formatTerminalSelectionsPrompt,
  removeTerminalSelectionsByIds,
  terminalSelections,
} from '../lib/terminalSelection'
import { usePreviewTabs } from './usePreviewTabs'

interface UseAppFileManagerOptions {
  cwd: () => string
  input: () => string
  send: (prefix?: string, images?: PromptImage[]) => void
  /** Stable identity of the active conversation — a send abandons ship when it changes mid-flight. */
  sessionKey?: () => string | null
  onTabActivated?: () => void
  onLastTabClosed?: () => void
}

export function useAppFileManager(options: UseAppFileManagerOptions) {
  const [attachedFiles, setAttachedFiles] = createSignal<string[]>([])
  const [lineComments, setLineComments] = createSignal<FileLineComment[]>([])
  const browserCtx = useBrowserContext()
  const imageCtx = useImageAttachments()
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

  const addLoadedSkill = (skill: SkillItem) => {
    setLoadedSkills((prev) => (prev.some((s) => s.name === skill.name) ? prev : [...prev, skill]))
  }

  const removeLoadedSkill = (name: string) => {
    setLoadedSkills((prev) => prev.filter((s) => s.name !== name))
  }

  /**
   * Read-then-clear: every async read completes before anything is consumed,
   * so a conversation switch mid-read leaves all context intact (null out).
   */
  const collectContextPrefix = async (originSession: string | null): Promise<string | null> => {
    const skills = loadedSkills()
    const files = attachedFiles()
    const termSelections = terminalSelections()
    const skillReads =
      skills.length > 0
        ? await Promise.all(
            skills.map((s) => window.openpi.readSkillFile(`${s.path}/SKILL.md`).catch(() => null))
          )
        : []
    const reads =
      files.length > 0
        ? await Promise.all(files.map((p) => window.openpi.readFile(p).catch(() => null)))
        : []
    if (key() !== originSession) return null

    // Consume exactly what was snapshotted — items added mid-read survive.
    let prefix = ''
    if (skills.length > 0) {
      const skillBlocks = buildSkillContextBlocks(skills, skillReads)
      if (skillBlocks.length > 0) prefix = skillBlocks.join('\n\n')
      const skillNames = new Set(skills.map((s) => s.name))
      setLoadedSkills((prev) => prev.filter((s) => !skillNames.has(s.name)))
    }
    if (files.length > 0) {
      const filePrefix = buildFileContextBlocks(files, reads).join('\n\n')
      prefix = prefix ? `${prefix}\n\n${filePrefix}` : filePrefix
      const fileSet = new Set(files)
      setAttachedFiles((prev) => prev.filter((p) => !fileSet.has(p)))
    }
    const comments = lineComments()
    if (comments.length > 0) {
      const commentsPrefix = formatFileLineCommentsPrompt(comments)
      prefix = prefix ? `${prefix}\n\n${commentsPrefix}` : commentsPrefix
      setLineComments([])
    }
    const browserPrefix = browserCtx.collectPrefix()
    if (browserPrefix) prefix = prefix ? `${prefix}\n\n${browserPrefix}` : browserPrefix
    if (termSelections.length > 0) {
      const termPrefix = formatTerminalSelectionsPrompt(termSelections)
      prefix = prefix ? `${prefix}\n\n${termPrefix}` : termPrefix
      removeTerminalSelectionsByIds(new Set(termSelections.map((s) => s.id)))
    }
    return prefix
  }

  const key = () => options.sessionKey?.() ?? null

  const handleSend = async () => {
    const originSession = key()
    await imageCtx.waitForPending()
    if (key() !== originSession) return
    const hasContext =
      loadedSkills().length > 0 ||
      attachedFiles().length > 0 ||
      lineComments().length > 0 ||
      browserCtx.hasContext() ||
      terminalSelections().length > 0 ||
      imageCtx.hasImages()
    if (!options.input().trim() && !hasContext) return
    const prefix = await collectContextPrefix(originSession)
    if (prefix === null) return
    const images = imageCtx.consumeImages()
    options.send(prefix || undefined, images.length > 0 ? images : undefined)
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
    browserElements: browserCtx.browserElements,
    browserSelections: browserCtx.browserSelections,
    browserConsole: browserCtx.browserConsole,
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
    openBrowserUrl: tabs.openBrowserUrl,
    pendingBrowserUrl: tabs.pendingBrowserUrl,
    consumePendingBrowserUrl: tabs.consumePendingBrowserUrl,
    openSubagentTab: tabs.openSubagentTab,
    closeTabById: tabs.closeTabById,
    closeFile: tabs.closeFile,
    closeDeletedFilePreviews: tabs.closeDeletedFilePreviews,
    renameFileInPreviews: tabs.renameFileInPreviews,
    addAttachedFile,
    removeAttachedFile,
    addLineComment,
    removeLineComment,
    attachedImages: imageCtx.attachedImages,
    imageError: imageCtx.imageError,
    addAttachedImage: imageCtx.addImageData,
    addAttachedImageFiles: imageCtx.addImageFiles,
    removeAttachedImage: imageCtx.removeAttachedImage,
    trackPendingImage: imageCtx.trackPending,
    clearImageError: imageCtx.clearImageError,
    removeBrowserElement: browserCtx.removeBrowserElement,
    removeBrowserSelection: browserCtx.removeBrowserSelection,
    removeBrowserConsole: browserCtx.removeBrowserConsole,
    addBrowserConsole: browserCtx.addBrowserConsole,
    addLoadedSkill,
    removeLoadedSkill,
    handleSend,
    toggleHiddenModel,
    openCommitDiff,
    navigateDiff,
    handleDiffOpen,
  }
}
