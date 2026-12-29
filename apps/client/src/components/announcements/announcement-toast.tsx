import { Check } from 'lucide-react'
import { toast } from 'sonner'

type ToastContent = {
  title: string
  description?: string
  actionLabel?: string
  onAction?: () => void
}

/** The small bottom-corner notice used after publishing an announcement or closing a note. */
export function showAnnouncementToast({ title, description, actionLabel, onAction }: ToastContent) {
  const mobile = typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches
  toast.custom((id) => <div className="announcement-toast" role="status">
    <Check aria-hidden="true" />
    <div className="announcement-toast-text">
      <span className="announcement-toast-title">{title}</span>
      {description && <span className="announcement-toast-description">{description}</span>}
    </div>
    {actionLabel && onAction && <button type="button" className="announcement-toast-action" onClick={() => {
      toast.dismiss(id)
      onAction()
    }}>{actionLabel}</button>}
  </div>, { position: mobile ? 'bottom-center' : 'bottom-right', unstyled: true, duration: 8000 })
}
