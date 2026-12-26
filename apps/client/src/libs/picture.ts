import { useLayoutEffect, useRef, useState } from 'react'

/** loading: not here yet. fading: arrived after a wait. shown: fully visible. failed: will not come. */
export type PictureState = 'loading' | 'fading' | 'shown' | 'failed'

/** A picture that arrives this fast was already in the browser, so it is shown without a fade. */
const AT_ONCE_MS = 100
/** Addresses that have loaded since the app opened: these show at once when they appear again. */
const loaded = new Set<string>()

/** Follows one <img>. Use it in a component keyed by src, so a new address starts over. */
export function usePicture(src: string) {
  const [state, setState] = useState<PictureState>(() => loaded.has(src) ? 'shown' : 'loading')
  const ref = useRef<HTMLImageElement>(null)
  const started = useRef(0)
  useLayoutEffect(() => {
    started.current = performance.now()
    if (ref.current?.complete && ref.current.naturalWidth > 0) { loaded.add(src); setState('shown') }
  }, [src])
  const imageProps = {
    ref,
    'data-picture': state,
    onLoad() {
      loaded.add(src)
      const atOnce = performance.now() - started.current < AT_ONCE_MS
      setState((current) => current !== 'loading' ? current : atOnce ? 'shown' : 'fading')
    },
    onError: () => setState('failed'),
    onAnimationEnd: () => setState('shown'),
  }
  return { state, imageProps }
}

/** GitHub serves profile pictures in any size; ask for twice the shown size, not the original. */
export function sizedPictureUrl(url: string, size: number) {
  if (!url.startsWith('https://avatars.githubusercontent.com/')) return url
  const sized = new URL(url)
  sized.searchParams.set('s', String(size * 2))
  return sized.toString()
}

/** The small square copy of a workspace banner, or the full banner for pictures saved before there was one. */
export const bannerIcon = (workspace: { bannerUrl: string | null; bannerIconUrl?: string | null }) => workspace.bannerIconUrl || workspace.bannerUrl
