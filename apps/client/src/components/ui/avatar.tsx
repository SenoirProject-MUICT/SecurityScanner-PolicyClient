import { useState } from 'react'
import { getInitials, safeImageUrl } from '@/libs/utils'

export type AvatarSize = 24 | 32 | 40 | 64 | 80

type AvatarProps = {
  /** The person's or workspace's name. Shown as initials until an image is available. */
  name: string
  /** Storage URL for the image. Missing or broken images fall back to the initials. */
  src?: string | null
  size?: AvatarSize
  /** A person is a circle; a workspace is a rounded square. */
  shape?: 'person' | 'workspace'
  className?: string
}

/**
 * Identity at a glance: a place (workspace) is a rounded square, a person is a circle.
 * Decorative by default, because the name is always next to it or in a control's label.
 */
export function Avatar({ name, src, size = 32, shape = 'person', className = '' }: AvatarProps) {
  const [failed, setFailed] = useState(false)
  const safeSrc = safeImageUrl(src)
  const showImage = Boolean(safeSrc) && !failed
  return <span className={`ui-avatar ui-avatar-${shape} ui-avatar-${size}${className ? ` ${className}` : ''}`} aria-hidden="true">
    {showImage
      ? <img src={safeSrc} alt="" onError={() => setFailed(true)} />
      : <span>{getInitials(name)}</span>}
  </span>
}
