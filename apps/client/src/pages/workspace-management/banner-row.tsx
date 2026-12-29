import { lazy, Suspense, useRef, useState, type DragEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { SettingsRow } from '@/components/settings/settings-row'
import { Avatar } from '@/components/ui/avatar'
import { BannerImage } from '@/components/banner-image'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { bannerIcon } from '@/libs/picture'
import { safeImageUrl } from '@/libs/utils'
import { useWorkspaces } from '@/libs/workspaces/hooks'
import type { WorkspaceOption } from '@/libs/workspaces'
import '@/components/settings/settings-button.css'

const loadWindow = () => import('./banner-upload-window')
const BannerUploadWindow = lazy(loadWindow)

/** The workspace banner: one picture that shows wide here and as the square sidebar image. */
export function BannerRow({ workspace, canEdit }: { workspace: WorkspaceOption; canEdit: boolean }) {
  const { t } = useTranslation('settings')
  const { removeBanner } = useWorkspaces()
  const phone = useIsMobile()
  const inputRef = useRef<HTMLInputElement>(null)
  const uploadRef = useRef<HTMLButtonElement>(null)
  const removeRef = useRef<HTMLButtonElement>(null)
  const dragDepth = useRef(0)
  /** A new id for each opening starts the window afresh. */
  const [picking, setPicking] = useState<{ id: number; files: File[]; open: boolean } | null>(null)
  const [removing, setRemoving] = useState(false)
  const [asking, setAsking] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const hasBanner = Boolean(workspace.bannerUrl)

  function openWindow(files: File[]) {
    setError('')
    setPicking((last) => ({ id: (last?.id ?? 0) + 1, files, open: true }))
  }

  /** A phone goes straight to its own photo picker; a computer opens the window, with its drop area. */
  function start() {
    if (!phone) return openWindow([])
    void loadWindow()
    inputRef.current?.click()
  }

  async function remove() {
    setAsking(false)
    setError('')
    setRemoving(true)
    try {
      await removeBanner(workspace.id)
      toast.success(t('workspace.banner.removed'))
      uploadRef.current?.focus()
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : t('workspace.banner.removeFailed'))
    } finally {
      setRemoving(false)
    }
  }

  const drag = canEdit ? {
    onDragEnter(event: DragEvent) {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      void loadWindow()
      dragDepth.current += 1
      setDragging(true)
    },
    onDragOver(event: DragEvent) {
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave(event: DragEvent) {
      event.preventDefault()
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setDragging(false)
    },
    onDrop(event: DragEvent) {
      event.preventDefault()
      dragDepth.current = 0
      setDragging(false)
      const files = [...(event.dataTransfer?.files ?? [])]
      if (files.length) openWindow(files)
    },
  } : {}

  return <SettingsRow label={t('workspace.banner.imageLabel')} help={canEdit ? t('workspace.banner.help') : t('workspace.banner.helpLocked')} helpId="workspace-banner-help" wide>
    <div className="ws-banner">
      <div className="ws-banner-previews">
        <div className={`ws-banner-wide${dragging ? ' is-dragging' : ''}`} data-testid="banner-preview" {...drag}>
          <BannerImage name={workspace.name} src={safeImageUrl(workspace.bannerUrl)} placeholder={workspace.bannerPlaceholder} initialsClassName="ws-banner-initials" priority />
        </div>
        <div className="ws-banner-square" data-testid="banner-square">
          <Avatar name={workspace.name} src={safeImageUrl(bannerIcon(workspace))} shape="workspace" size={40} />
          <small>{t('workspace.banner.sidebar')}</small>
        </div>
      </div>
      {canEdit && <div className="ws-banner-actions">
        <Button
          ref={uploadRef}
          type="button"
          variant="outline"
          size="sm"
          className="settings-button settings-button-secondary settings-button-sm"
          aria-describedby="workspace-banner-help"
          onPointerEnter={() => void loadWindow()}
          onFocus={() => void loadWindow()}
          onClick={start}
        ><Upload aria-hidden="true" data-icon="inline-start" />{hasBanner ? t('workspace.banner.change') : t('workspace.banner.upload')}</Button>
        {hasBanner && <Button ref={removeRef} type="button" variant="ghost" size="sm" className="settings-button settings-button-ghost settings-button-sm settings-button-danger" disabled={removing} onClick={() => setAsking(true)}>{t('workspace.banner.remove')}</Button>}
        {dragging && <span className="ws-banner-drop-hint" aria-live="polite">{t('workspace.banner.drop')}</span>}
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="settings-visually-hidden"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) openWindow([file])
          }}
        />
      </div>}
      {error && <p role="alert" className="settings-field-error"><AlertCircle aria-hidden="true" />{error}</p>}
    </div>
    {picking && <Suspense fallback={null}>
      <BannerUploadWindow
        key={picking.id}
        workspace={workspace}
        open={picking.open}
        initialFiles={picking.files}
        onOpenChange={(open) => setPicking((current) => current && { ...current, open })}
        returnFocus={uploadRef}
      />
    </Suspense>}
    <AlertDialog open={asking} onOpenChange={setAsking}>
      <AlertDialogContent finalFocus={() => removeRef.current ?? uploadRef.current}>
        <AlertDialogHeader><AlertDialogTitle>{t('workspace.banner.removeTitle')}</AlertDialogTitle><AlertDialogDescription>{t('workspace.banner.removeBody')}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className={phone ? 'h-11' : undefined}>{t('workspace.banner.keep')}</AlertDialogCancel>
          <AlertDialogAction className={phone ? 'h-11' : undefined} variant="destructive" onClick={() => void remove()}>{t('workspace.banner.removeBanner')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </SettingsRow>
}
