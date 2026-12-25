import { CircleAlert } from 'lucide-react'

/** What the page hands every window that changes a label. */
export type LabelWindowProps = {
  open: boolean
  /** A change is on its way: it cannot be sent again, and the window stays until there is an answer. */
  isSaving: boolean
  error: string
  onClose: () => void
  /** Where focus goes once the window closes. `false` leaves it to the page. */
  finalFocus: () => HTMLElement | false
}

export function LabelWindowError({ message }: { message: string }) {
  if (!message) return null
  return <p className="labels-form-error" role="alert"><CircleAlert aria-hidden="true" /><span>{message}</span></p>
}
