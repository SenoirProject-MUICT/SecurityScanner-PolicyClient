import { lazy, Suspense, useRef, useState, type DragEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { SettingsRow } from '@/components/settings/settings-row'
import { useAuthMutations } from '@/libs/auth/hooks'
import type { AuthUser } from '@/libs/auth/types'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import '@/components/settings/settings-button.css'

const loadWindow = () => import('./avatar-upload-window')
const AvatarUploadWindow = lazy(loadWindow)

export function PhotoRow({ user }: { user: AuthUser }) {
  const { t } = useTranslation('settings')
  const { deleteAvatar } = useAuthMutations()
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
  const hasPhoto = Boolean(user.avatarUrl)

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

  async function removePhoto() {
    setAsking(false)
    setError('')
    setRemoving(true)
    try {
      await deleteAvatar()
      toast.success(t('accountSettings.photoRemoved'))
      uploadRef.current?.focus()
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : t('accountSettings.photoRemoveFailed'))
    } finally {
      setRemoving(false)
    }
  }

  const drag = {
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
  }

  return <SettingsRow rowId="photo" label={t('accountSettings.photoLabel')} help={t('accountSettings.photoHelp')} helpId="account-photo-help">
    <div className="settings-photo">
      <div className={`settings-photo-avatar${dragging ? ' is-dragging' : ''}`} {...drag}>
        <Avatar key={user.avatarUrl ?? 'initials'} name={user.name} src={user.avatarUrl} size={64} />
      </div>
      <div className="settings-photo-actions">
        <Button
          ref={uploadRef}
          type="button"
          variant="outline"
          size="sm"
          className="settings-button settings-button-secondary settings-button-sm"
          aria-describedby="account-photo-help"
          onPointerEnter={() => void loadWindow()}
          onFocus={() => void loadWindow()}
          onClick={start}
        ><Upload aria-hidden="true" data-icon="inline-start" />{hasPhoto ? t('accountSettings.changePhoto') : t('accountSettings.uploadPhoto')}</Button>
        {hasPhoto && <Button
          ref={removeRef}
          type="button"
          variant="ghost"
          size="sm"
          className="settings-button settings-button-ghost settings-button-sm settings-button-danger"
          disabled={removing}
          onClick={() => setAsking(true)}
        >{t('accountSettings.remove')}</Button>}
        {dragging && <span className="settings-drop-hint" aria-live="polite">{t('accountSettings.dropToStart')}</span>}
        <input
          ref={inputRef}
          id="account-photo-input"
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
      </div>
    </div>
    {error && <p role="alert" className="settings-field-error"><AlertCircle aria-hidden="true" />{error}</p>}
    {picking && <Suspense fallback={null}>
      <AvatarUploadWindow
        key={picking.id}
        user={user}
        open={picking.open}
        initialFiles={picking.files}
        onOpenChange={(open) => setPicking((current) => current && { ...current, open })}
        returnFocus={uploadRef}
      />
    </Suspense>}
    <AlertDialog open={asking} onOpenChange={setAsking}>
      <AlertDialogContent finalFocus={() => removeRef.current ?? uploadRef.current}>
        <AlertDialogHeader><AlertDialogTitle>{t('accountSettings.removePhotoTitle')}</AlertDialogTitle><AlertDialogDescription>{t('accountSettings.removePhotoBody')}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className={phone ? 'h-11' : undefined}>{t('accountSettings.keepPhoto')}</AlertDialogCancel>
          <AlertDialogAction className={phone ? 'h-11' : undefined} variant="destructive" onClick={() => void removePhoto()}>{t('accountSettings.removePhoto')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </SettingsRow>
}
