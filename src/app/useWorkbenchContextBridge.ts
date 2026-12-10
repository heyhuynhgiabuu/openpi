/**
 * Workbench context bridge: reports what the user is looking at — the file in
 * the preview pane and the visible terminal's recent output — to main, where it
 * feeds the steering context prefix.
 */

import { createTrackedEffect } from 'solid-js'
import type { useAppFileManager } from '../hooks/useAppFileManager'
import type { useOpenPiSession } from '../hooks/useOpenPiSession'
import { isSpecialPreviewTab } from '../lib/previewTabs'
import { terminalSnippet } from '../lib/terminalSnippet'

export function useWorkbenchContextBridge(
  fm: ReturnType<typeof useAppFileManager>,
  session: ReturnType<typeof useOpenPiSession>,
  sidePanelOpen: () => boolean
): void {
  createTrackedEffect(() => {
    const files = fm.openFiles()
    const idx = fm.activeFileIdx()
    const relPath = files[idx]
    const cwd = session.selectedWorkspacePath
    const snippet = terminalSnippet()
    if (sidePanelOpen() && relPath && !isSpecialPreviewTab(relPath) && cwd) {
      const absPath = `${cwd}/${relPath}`
      window.openpi.workbenchContext.update({
        visibleFile: relPath,
        visibleFileAbs: absPath,
        terminalOutput: snippet,
      })
    } else {
      window.openpi.workbenchContext.update({
        visibleFile: null,
        visibleFileAbs: null,
        terminalOutput: snippet,
      })
    }
  })
}
