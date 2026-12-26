import { sizedPictureUrl, usePicture } from '@/libs/picture'
import { getInitials, safeImageUrl } from '@/libs/utils'

export type AvatarSize = 24 | 32 | 40 | 64 | 80

type AvatarProps = {
  /** The person's or workspace's name. Shown as initials until an image is available. */
  name: string
  /** Storage or GitHub URL for the image. Missing or broken images fall back to the initials. */
  src?: string | null
  size?: AvatarSize
  /** A person is a circle; a workspace is a rounded square. */
  shape?: 'person' | 'workspace'
  /** Hide the avatar from screen readers. Leave on when the name is written next to it; turn off when it stands alone. */
  decorative?: boolean
  className?: string
}

/**
 * Identity at a glance: a place (workspace) is a rounded square, a person is a circle.
 * The initials show until the picture is ready, then it fades in over them; they stay for good when
 * there is no picture or it fails to load. The box has a fixed size, so nothing moves the layout.
 * Decorative by default, because the name is almost always next to it.
 */
export function Avatar({ name, src, size = 32, shape = 'person', decorative = true, className = '' }: AvatarProps) {
  const safeSrc = sizedPictureUrl(safeImageUrl(src), size)
  const accessibility = decorative ? { 'aria-hidden': true as const } : { role: 'img' as const, 'aria-label': name }
  return <span className={`ui-avatar ui-avatar-${shape} ui-avatar-${size}${className ? ` ${className}` : ''}`} {...accessibility}>
    {safeSrc ? <AvatarPicture key={safeSrc} src={safeSrc} initials={getInitials(name)} /> : <span>{getInitials(name)}</span>}
  </span>
}

function AvatarPicture({ src, initials }: { src: string; initials: string }) {
  const { state, imageProps } = usePicture(src)
  return <>
    {state !== 'shown' && <span>{initials}</span>}
    {state !== 'failed' && <img {...imageProps} src={src} alt="" loading="lazy" decoding="async" />}
  </>
}
