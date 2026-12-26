import { usePicture } from '@/libs/picture'
import { getInitials, safeImageUrl } from '@/libs/utils'

type BannerImageProps = {
  /** The workspace's name, for the initials shown when there is no picture or it fails. */
  name: string
  src?: string | null
  /** A tiny blurred copy as a data: URL. Missing for transparent and older pictures, which only fade in. */
  placeholder?: string | null
  /** The first banner on screen: loaded first instead of lazily. */
  priority?: boolean
  initialsClassName?: string
}

/**
 * A workspace banner that fills its parent, which reserves the space (position: relative, overflow: hidden).
 * The blurred copy shows at once and the sharp picture fades in over it.
 */
export function BannerImage({ name, src, ...rest }: BannerImageProps) {
  const safeSrc = safeImageUrl(src)
  if (!safeSrc) return <span className={rest.initialsClassName} aria-hidden="true">{getInitials(name)}</span>
  return <Picture key={safeSrc} name={name} src={safeSrc} {...rest} />
}

function Picture({ name, src, placeholder, priority = false, initialsClassName }: BannerImageProps & { src: string }) {
  const { state, imageProps } = usePicture(src)
  // Only an inline picture: a placeholder must never cause a request of its own.
  const blur = placeholder?.startsWith('data:image/webp;base64,') ? safeImageUrl(placeholder) : ''
  return <>
    {state === 'failed' && <span className={initialsClassName} aria-hidden="true">{getInitials(name)}</span>}
    {blur && state !== 'shown' && <img className="picture-blur" data-gone={state === 'failed' || undefined} src={blur} alt="" />}
    {state !== 'failed' && <img {...imageProps} className="picture" src={src} alt="" loading={priority ? 'eager' : 'lazy'} fetchPriority={priority ? 'high' : 'auto'} decoding="async" />}
  </>
}
