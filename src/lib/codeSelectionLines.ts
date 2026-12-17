export interface CodeLineRange {
  startLine: number
  endLine: number
}

function isAtRowStart(row: HTMLElement, codeEl: HTMLElement, node: Node): boolean {
  if (node === row || node === codeEl) return true
  if (!row.contains(node)) return false
  let current: Node | null = node
  while (current && current !== row && current !== codeEl) {
    if (current.previousSibling) return false
    current = current.parentNode
  }
  return true
}

/**
 * Resolve the 1-based inclusive line range selected inside a `CodePreview`
 * container. Handles multi-line drags, dragging past the last line, and
 * Chromium's triple-click end boundary (`endOffset === 0` at the start of the
 * following line).
 */
export function resolveSelectedCodeLines(
  container: HTMLElement,
  selection: Selection | null
): CodeLineRange | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (!container.contains(range.commonAncestorContainer)) return null

  const rows = container.querySelectorAll<HTMLElement>('[data-ln]')
  const matched: Array<{ lineNum: number; row: HTMLElement; codeEl: HTMLElement }> = []
  for (const row of rows) {
    const lineNum = Number.parseInt(row.getAttribute('data-ln') ?? '', 10)
    if (!Number.isFinite(lineNum) || lineNum < 1) continue
    const codeEl = row.querySelector<HTMLElement>('.fv-code-text') ?? row
    if (range.intersectsNode(codeEl)) {
      matched.push({ lineNum, row, codeEl })
    }
  }
  if (matched.length === 0) return null

  if (matched.length > 1 && range.endOffset === 0) {
    const last = matched[matched.length - 1]
    if (last && isAtRowStart(last.row, last.codeEl, range.endContainer)) {
      matched.pop()
    }
  }
  if (matched.length === 0) return null
  return {
    startLine: matched[0].lineNum,
    endLine: matched[matched.length - 1].lineNum,
  }
}
