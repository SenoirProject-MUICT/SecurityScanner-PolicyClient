import { useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import { AlertCircle, LoaderCircle, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { SettingsRow } from '@/components/settings/settings-row'
import { Avatar } from '@/components/ui/avatar'
import { BannerImage } from '@/components/banner-image'
import { bannerIcon } from '@/libs/picture'
import { safeImageUrl } from '@/libs/utils'
import { useWorkspaces } from '@/libs/workspaces/hooks'
import type { WorkspaceOption } from '@/libs/workspaces'
import '@/components/settings/settings-button.css'

const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/webp']
const MAX_BANNER_BYTES = 2 * 1024 * 1024

function uploadError(cause: unknown) {
  const message = cause instanceof Error ? cause.message : ''
  // A transport failure gets the connection copy; a server rejection says what is wrong with the file.
  if (!message || /could not reach|network|failed to fetch/i.test(message)) return 'Couldn’t upload the banner. Check your connection and try again.'
  return message
}

function validationError(file: File) {
  if (!ACCEPTED_TYPES.includes(file.type)) return 'Use a PNG, JPEG or WebP image.'
  if (file.size > MAX_BANNER_BYTES) return `That image is ${(file.size / (1024 * 1024)).toFixed(1)} MB. Choose one up to 2 MB.`
  return ''
}

/** The workspace banner: one upload that shows wide here and as the square sidebar image. */
export function BannerRow({ workspace, canEdit }: { workspace: WorkspaceOption; canEdit: boolean }) {
  const { uploadBanner, removeBanner } = useWorkspaces()
  const inputRef = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)
  const [uploading, setUploading] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [localPreview, setLocalPreview] = useState('')
  // While uploading, both previews show the chosen file; its saved copies do not exist yet.
  const preview = uploading && localPreview ? localPreview : ''
  const src = safeImageUrl(preview || workspace.bannerUrl)
  const iconSrc = safeImageUrl(preview || bannerIcon(workspace))

  async function startUpload(file: File) {
    setError('')
    const invalid = validationError(file)
    if (invalid) { setError(invalid); return }
    const preview = URL.createObjectURL(file)
    setLocalPreview(preview)
    setUploading(true)
    try {
      await uploadBanner(workspace.id, file)
      toast.success('Banner updated')
    } catch (cause) {
      setError(uploadError(cause))
    } finally {
      setUploading(false)
      setLocalPreview('')
      URL.revokeObjectURL(preview)
    }
  }

  async function remove() {
    setError('')
    setRemoving(true)
    try {
      await removeBanner(workspace.id)
      toast.success('Banner removed')
    } catch {
      setError('Couldn’t remove the banner. Try again.')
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
    if (!canEdit || uploading || !event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    dragDepth.current += 1
    setDragging(true)
  }
  function onDragOver(event: DragEvent<HTMLDivElement>) {
    if (!canEdit || uploading) return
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
    if (!canEdit || uploading) return
    const file = event.dataTransfer?.files?.[0]
    if (file) void startUpload(file)
  }

  return <SettingsRow label="Banner image" help={canEdit ? 'PNG, JPEG or WebP, up to 2 MB. Wide images work best (3:1).' : 'Only the workspace owner can change the banner.'} helpId="workspace-banner-help" wide>
    <div className="ws-banner">
      <div className="ws-banner-previews">
        <div className={`ws-banner-wide${dragging ? ' is-dragging' : ''}${uploading ? ' is-busy' : ''}`} aria-busy={uploading || undefined} data-testid="banner-preview" onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
          <BannerImage name={workspace.name} src={src} placeholder={preview ? null : workspace.bannerPlaceholder} initialsClassName="ws-banner-initials" priority />
          {uploading && <span className="ws-banner-busy"><LoaderCircle aria-hidden="true" /></span>}
          {dragging && !uploading && <span className="ws-banner-drop" aria-live="polite">Drop to upload</span>}
        </div>
        <div className="ws-banner-square">
          <Avatar name={workspace.name} src={iconSrc} shape="workspace" size={40} />
          <small>Sidebar</small>
        </div>
      </div>
      {canEdit && <div className="ws-banner-actions">
        <Button type="button" variant="outline" size="sm" className="settings-button settings-button-secondary settings-button-sm" aria-describedby="workspace-banner-help" disabled={uploading || removing} onClick={() => inputRef.current?.click()}>
          {uploading ? 'Uploading…' : <><Upload aria-hidden="true" data-icon="inline-start" />Upload image</>}
        </Button>
        {workspace.bannerUrl && !uploading && <Button type="button" variant="ghost" size="sm" className="settings-button settings-button-ghost settings-button-sm" disabled={removing} onClick={() => void remove()}>Remove</Button>}
        <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp" className="settings-visually-hidden" tabIndex={-1} aria-hidden="true" data-testid="banner-input" onChange={onFileChange} />
      </div>}
      {error && <p role="alert" className="settings-field-error"><AlertCircle aria-hidden="true" />{error}</p>}
    </div>
  </SettingsRow>
}
