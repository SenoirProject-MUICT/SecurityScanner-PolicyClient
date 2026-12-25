import { useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import { AlertCircle, LoaderCircle, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { SettingsRow } from '@/components/settings/settings-row'
import { useAuthMutations } from '@/libs/auth/hooks'
import type { AuthUser } from '@/libs/auth/types'
import '@/components/settings/settings-button.css'

const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/webp']
const MAX_AVATAR_BYTES = 2 * 1024 * 1024

function validationError(file: File) {
  if (!ACCEPTED_TYPES.includes(file.type)) return 'Zentra accepts PNG, JPEG or WebP images.'
  if (file.size > MAX_AVATAR_BYTES) return `That file is ${(file.size / (1024 * 1024)).toFixed(1)} MB. Choose an image up to 2 MB.`
  return ''
}

function uploadError(cause: unknown) {
  const message = cause instanceof Error ? cause.message : ''
  // A transport failure gets the design's connection copy; a server rejection keeps its own message.
  if (!message || /could not reach|network|failed to fetch/i.test(message)) return "Couldn't upload your photo. Check your connection and try again."
  return message
}

export function PhotoRow({ user }: { user: AuthUser }) {
  const { uploadAvatar, deleteAvatar } = useAuthMutations()
  const inputRef = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)
  const [uploading, setUploading] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const hasPhoto = Boolean(user.avatarUrl)

  async function startUpload(file: File) {
    setError('')
    const invalid = validationError(file)
    if (invalid) { setError(invalid); return }
    setUploading(true)
    try {
      await uploadAvatar(file)
      toast.success('Photo updated')
    } catch (cause) {
      setError(uploadError(cause))
    } finally {
      setUploading(false)
    }
  }

  async function removePhoto() {
    setError('')
    setRemoving(true)
    try {
      await deleteAvatar()
      toast.success('Photo removed')
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "Couldn't remove your photo. Try again.")
    } finally {
      setRemoving(false)
    }
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) void startUpload(file)
  }

  function onDragEnter(event: DragEvent<HTMLDivElement>) {
    if (uploading || !event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    dragDepth.current += 1
    setDragging(true)
  }

  function onDragOver(event: DragEvent<HTMLDivElement>) {
    if (uploading) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  function onDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragging(false)
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    if (uploading) return
    const file = event.dataTransfer?.files?.[0]
    if (file) void startUpload(file)
  }

  return <SettingsRow rowId="photo" label="Photo" help="PNG, JPEG or WebP, up to 2 MB." helpId="account-photo-help">
    <div className="settings-photo">
      <div
        className={`settings-photo-avatar${dragging ? ' is-dragging' : ''}`}
        aria-busy={uploading || undefined}
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <Avatar key={user.avatarUrl ?? 'initials'} name={user.name} src={user.avatarUrl} size={64} />
        {uploading && <span className="settings-photo-busy"><LoaderCircle aria-hidden="true" /></span>}
        {dragging && !uploading && <span className="settings-drop-hint" aria-live="polite">Drop to upload</span>}
      </div>
      <div className="settings-photo-actions">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="settings-button settings-button-secondary settings-button-sm"
          aria-describedby="account-photo-help"
          disabled={uploading}
          onClick={() => inputRef.current?.click()}
        >
          {uploading ? 'Uploading…' : <><Upload aria-hidden="true" data-icon="inline-start" />Upload photo</>}
        </Button>
        {hasPhoto && !uploading && <Button
          type="button"
          variant="ghost"
          size="sm"
          className="settings-button settings-button-ghost settings-button-sm"
          disabled={removing}
          onClick={() => void removePhoto()}
        >Remove</Button>}
        <input
          ref={inputRef}
          id="account-photo-input"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="settings-visually-hidden"
          tabIndex={-1}
          aria-hidden="true"
          onChange={onFileChange}
        />
      </div>
    </div>
    {error && <p role="alert" className="settings-field-error"><AlertCircle aria-hidden="true" />{error}</p>}
  </SettingsRow>
}
