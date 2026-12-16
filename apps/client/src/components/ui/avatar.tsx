import { Avatar as AvatarPrimitive } from '@base-ui/react/avatar'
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
 * Built on the Base UI Avatar: the picture shows once it has loaded, the initials until then
 * and for good when there is no picture or it fails to load. The box has a fixed size, so
 * neither state moves the layout. Decorative by default, because the name is almost always next to it.
 */
export function Avatar({ name, src, size = 32, shape = 'person', decorative = true, className = '' }: AvatarProps) {
  const safeSrc = safeImageUrl(src)
  const accessibility = decorative ? { 'aria-hidden': true as const } : { role: 'img' as const, 'aria-label': name }
  return <AvatarPrimitive.Root className={`ui-avatar ui-avatar-${shape} ui-avatar-${size}${className ? ` ${className}` : ''}`} {...accessibility}>
    {safeSrc && <AvatarPrimitive.Image src={safeSrc} alt="" loading="lazy" decoding="async" keepMounted />}
    <AvatarPrimitive.Fallback>{getInitials(name)}</AvatarPrimitive.Fallback>
  </AvatarPrimitive.Root>
}
