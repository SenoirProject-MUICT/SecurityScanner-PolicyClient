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
  if (!channel) return null
  const handle = formatChannelHandle(channel.label)
  const providerName = CHANNEL_PROVIDER_LABEL[channel.provider]

  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <AlertDialogContent className="nc-confirm-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>Disconnect {handle}?</AlertDialogTitle>
          <AlertDialogDescription>
            Zentra forgets the address and stops sending. Messages already in {providerName} stay there.
            Remove the webhook in {providerName} too if you don’t need it.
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
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            className="nc-danger-confirm"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? 'Disconnecting…' : 'Disconnect'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
