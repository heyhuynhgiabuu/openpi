/**
 * Hydrates rendered `.md-pill--file[data-file-path]` pills inside MarkdownContent
 * with the same Material Icon Theme SVGs used by `<FileIcon />` in tool rows.
 */

import { getCachedFileIconUrl, loadFileIconUrl } from './fileIcons'

function attachIcon(pill: HTMLElement, url: string, isCancelled: () => boolean): void {
  if (isCancelled() || !pill.isConnected) return
  if (pill.querySelector(':scope > .md-pill-icon')) return
  const img = document.createElement('img')
  img.className = 'md-pill-icon'
  img.src = url
  img.alt = ''
  img.width = 13
  img.height = 13
  img.draggable = false
  img.setAttribute('aria-hidden', 'true')
  pill.prepend(img)
  pill.classList.add('has-file-icon')
}

export function hydrateMarkdownFileIcons(container: HTMLElement): () => void {
  const pills = container.querySelectorAll<HTMLElement>('.md-pill--file[data-file-path]')
  if (pills.length === 0) return () => undefined

  let cancelled = false
  const isCancelled = () => cancelled

  for (const pill of pills) {
    const rawPath = pill.getAttribute('data-file-path')
    if (!rawPath) continue
    const fileName = rawPath.split('/').pop() ?? rawPath
    const cached = getCachedFileIconUrl(fileName)
    if (cached) {
      attachIcon(pill, cached, isCancelled)
      continue
    }
    void loadFileIconUrl(fileName).then((url) => {
      if (url) attachIcon(pill, url, isCancelled)
    })
  }

  return () => {
    cancelled = true
  }
}
