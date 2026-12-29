import { useTranslation } from 'react-i18next'
import { CircleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { CHANNEL_PROVIDER_LABEL, formatChannelHandle } from '@/libs/notification-channels/events'
import type { NotificationChannel } from '@/libs/notification-channels/types'
import '@/components/settings/settings-button.css'

type Props = {
  channel: NotificationChannel | null
  open: boolean
  busy: boolean
  error: string | null
  onClose: () => void
  onConfirm: () => void
}

export function DisconnectChannelDialog({ channel, open, busy, error, onClose, onConfirm }: Props) {
  const { t } = useTranslation('settings')
  if (!channel) return null
  const handle = formatChannelHandle(channel.label)
  const providerName = CHANNEL_PROVIDER_LABEL[channel.provider]

  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <AlertDialogContent className="nc-confirm-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{t('notificationChannels.disconnect.title', { handle })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('notificationChannels.disconnect.description', { provider: providerName })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p className="nc-field-error" role="alert">
            <CircleAlert aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}
        <AlertDialogFooter>
          <Button
            type="button"
            variant="outline"
            className="settings-button settings-button-secondary"
            disabled={busy}
            onClick={onClose}
          >
            {t('notificationChannels.disconnect.cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            className="nc-danger-confirm"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? t('notificationChannels.disconnect.disconnecting') : t('notificationChannels.disconnect.disconnect')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
