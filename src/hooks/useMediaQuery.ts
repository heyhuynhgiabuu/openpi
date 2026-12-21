import { createSignal, onCleanup } from 'solid-js'

export function useMediaQuery(query: string): () => boolean {
  const mq =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query)
      : null
  const [matches, setMatches] = createSignal(mq?.matches ?? false)
  if (mq) {
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches)
    mq.addEventListener('change', onChange)
    onCleanup(() => mq.removeEventListener('change', onChange))
  }
  return matches
}
