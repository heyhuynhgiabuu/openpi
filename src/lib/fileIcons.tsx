/**
 * Material Icon Theme renderer for OpenPi file trees.
 *
 * Dynamically imports `./materialIconLoader` on first icon mount so the manifest
 * and SVG glob table stay out of the renderer entry bundle.
 */

import { File, Folder, FolderOpen } from '@/lib/icons'
import { type Component, createTrackedEffect, createSignal, Show, untrack } from 'solid-js'

type MaterialIconLoaderModule = typeof import('./materialIconLoader')

const [loaderModule, setLoaderModule] = createSignal<MaterialIconLoaderModule | null>(null)
let loaderPromise: Promise<MaterialIconLoaderModule | null> | null = null

function ensureLoaderModule(): Promise<MaterialIconLoaderModule | null> {
  const existing = untrack(loaderModule)
  if (existing) return Promise.resolve(existing)
  if (loaderPromise) return loaderPromise
  loaderPromise = import('./materialIconLoader')
    .then((mod) => {
      if (typeof document !== 'undefined') setLoaderModule(mod)
      return mod
    })
    .catch(() => {
      loaderPromise = null
      return null
    })
  return loaderPromise
}

function useLazyIconUrl(
  resolveKey: (mod: MaterialIconLoaderModule) => string | null
): () => string | null {
  const [url, setUrl] = createSignal<string | null>(null)
  createTrackedEffect(() => {
    const mod = loaderModule()
    if (!mod) {
      void ensureLoaderModule()
      return
    }
    const key = resolveKey(mod)
    if (!key) {
      setUrl(null)
      return
    }
    const cached = mod.getCachedIconUrl(key)
    if (cached !== undefined) {
      setUrl(cached)
      return
    }
    let cancelled = false
    void mod
      .loadIconUrl(key)
      .then((loaded) => {
        if (!cancelled && typeof document !== 'undefined') setUrl(loaded)
      })
      .catch(() => {
        if (!cancelled && typeof document !== 'undefined') setUrl(null)
      })
    return () => {
      cancelled = true
    }
  })
  return url
}

interface FileIconProps {
  name: string
  size?: number
  class?: string
}

export const FileIcon: Component<FileIconProps> = (props) => {
  const size = () => props.size ?? 16
  const src = useLazyIconUrl((mod) => mod.resolveFileIconKey(props.name))

  return (
    <span
      class={props.class}
      aria-hidden="true"
      style={{ display: 'inline-flex', 'align-items': 'center', 'flex-shrink': '0' }}
    >
      <Show when={src()} fallback={<File size={size()} />}>
        {(iconSrc) => (
          <img
            src={iconSrc()}
            alt=""
            width={size()}
            height={size()}
            draggable={false}
            style={{ display: 'block', width: `${size()}px`, height: `${size()}px` }}
          />
        )}
      </Show>
    </span>
  )
}

export const FolderIcon: Component<{ name?: string; size?: number; open?: boolean }> = (props) => {
  const size = () => props.size ?? 16
  const src = useLazyIconUrl((mod) => mod.resolveFolderIconKey(props.name, props.open))

  return (
    <span
      aria-hidden="true"
      style={{ display: 'inline-flex', 'align-items': 'center', 'flex-shrink': '0' }}
    >
      <Show
        when={src()}
        fallback={props.open ? <FolderOpen size={size()} /> : <Folder size={size()} />}
      >
        {(iconSrc) => (
          <img
            src={iconSrc()}
            alt=""
            width={size()}
            height={size()}
            draggable={false}
            style={{ display: 'block', width: `${size()}px`, height: `${size()}px` }}
          />
        )}
      </Show>
    </span>
  )
}

export const GenericFileIcon: Component<{ size?: number }> = (props) => (
  <FileIcon name="" size={props.size} />
)

export function getCachedFileIconUrl(name: string): string | null {
  const mod = untrack(loaderModule)
  if (!mod) return null
  const key = mod.resolveFileIconKey(name)
  return key ? (mod.getCachedIconUrl(key) ?? null) : null
}

export async function loadFileIconUrl(name: string): Promise<string | null> {
  const mod = await ensureLoaderModule()
  if (!mod) return null
  const key = mod.resolveFileIconKey(name)
  return key ? mod.loadIconUrl(key) : null
}
