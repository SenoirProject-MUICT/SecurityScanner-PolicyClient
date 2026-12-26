/** The picture upload window set up for the profile picture. Loaded only when it is first needed. */
import type { RefObject } from 'react'
import { toast } from 'sonner'
import { PictureUploadWindow, type PictureKind, type PreviewContext } from '@/components/picture-upload/picture-upload-window'
import { Avatar, type AvatarSize } from '@/components/ui/avatar'
import { useAuthMutations } from '@/libs/auth/hooks'
import type { AuthUser } from '@/libs/auth/types'

/** Zentra saves 192 × 192, so twice that is sent and anything smaller than it would look blurry. */
const PROFILE_PICTURE: PictureKind = {
  title: 'Profile picture',
  saveLabel: 'Save photo',
  minimum: { width: 192, height: 192 },
  frames: [{ key: 'avatar', name: 'Photo frame', label: 'Photo', shape: 'round', output: { width: 384, height: 384 }, sharp: { width: 192, height: 192 } }],
}

/** The real avatar shape, filled with the live crop. */
function Face({ draw, size }: { draw: PreviewContext['draw']; size: AvatarSize }) {
  return <span className={`ui-avatar ui-avatar-person ui-avatar-${size}`} aria-hidden="true">{draw(size)}</span>
}

function Previews({ user, draw, phone, transparent }: PreviewContext & { user: AuthUser }) {
  if (transparent) {
    return <div className="pic-swatches">
      {(['Light', 'Dark'] as const).map((theme) => <div key={theme} className={`pic-swatch pic-swatch-${theme.toLowerCase()}`}>
        {!phone && <Face draw={draw} size={64} />}
        <div className="pic-person"><Face draw={draw} size={phone ? 40 : 24} /><div><strong>{user.name}</strong><small>{theme}</small></div></div>
      </div>)}
    </div>
  }
  if (phone) return <div className="pic-person"><Face draw={draw} size={40} /><div><strong>{user.name}</strong><small>How teammates see you in Members</small></div></div>
  return <>
    <div>
      <p className="pic-preview-label">In Members</p>
      <div className="pic-person"><Face draw={draw} size={32} /><div><strong>{user.name}</strong><small>{user.email}</small></div></div>
    </div>
    <div>
      <p className="pic-preview-label">On a policy</p>
      <div className="pic-person"><Face draw={draw} size={24} /><span>by {user.name} · 2 days ago</span></div>
    </div>
    <div>
      <p className="pic-preview-label">In your settings</p>
      <Face draw={draw} size={64} />
    </div>
  </>
}

export default function AvatarUploadWindow({ user, open, initialFiles, onOpenChange, returnFocus }: {
  user: AuthUser
  open: boolean
  initialFiles: File[]
  onOpenChange: (open: boolean) => void
  returnFocus: RefObject<HTMLElement | null>
}) {
  const { uploadAvatar } = useAuthMutations()
  return <PictureUploadWindow
    kind={PROFILE_PICTURE}
    open={open}
    initialFiles={initialFiles}
    onOpenChange={onOpenChange}
    returnFocus={returnFocus}
    placeholder={<Avatar name={user.name} src={user.avatarUrl} size={80} />}
    previews={(context) => <Previews user={user} {...context} />}
    onSave={async (files, options) => {
      await uploadAvatar(files.avatar, options)
      toast.success('Photo updated')
    }}
  />
}
