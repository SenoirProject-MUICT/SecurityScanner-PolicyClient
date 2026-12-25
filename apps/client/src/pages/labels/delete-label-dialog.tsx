import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { policyCountText } from './types'

type Props = {
  open: boolean
  name: string
  count: number
  isDeleting: boolean
  onClose: () => void
  onDelete: () => void
  onShowPolicies: () => void
  /** Where focus goes once the window closes. `false` leaves it to the page. */
  finalFocus: () => HTMLElement | false
}

export function DeleteLabelDialog({ open, name, count, isDeleting, onClose, onDelete, onShowPolicies, finalFocus }: Props) {
  return <AlertDialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
    <AlertDialogContent finalFocus={finalFocus}>
      <AlertDialogHeader>
        <AlertDialogTitle>{count ? `“${name}” is used by ${policyCountText(count)}` : `Delete “${name}”?`}</AlertDialogTitle>
        <AlertDialogDescription>{count
          ? `Take the label off ${count === 1 ? 'that policy' : 'those policies'} first. Then you can delete it here.`
          : 'No policies use it. You can’t undo this.'}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{count ? 'Close' : 'Cancel'}</AlertDialogCancel>
        {count
          ? <Button onClick={onShowPolicies}>View {policyCountText(count)}</Button>
          : <Button variant="destructive" disabled={isDeleting} onClick={onDelete}>{isDeleting ? 'Deleting…' : 'Delete label'}</Button>}
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
