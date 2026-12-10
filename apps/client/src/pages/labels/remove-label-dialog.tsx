import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'

type Props = {
  open: boolean
  name: string
  count: number
  isRemoving: boolean
  onClose: () => void
  onRemove: () => void
  onBrowse: () => void
  /** Where focus goes once the dialog closes, since the row that opened it may be gone. */
  finalFocus: () => HTMLElement | null
}

export function RemoveLabelDialog({ open, name, count, isRemoving, onClose, onRemove, onBrowse, finalFocus }: Props) {
  const policies = `${count} ${count === 1 ? 'policy' : 'policies'}`
  return <AlertDialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
    <AlertDialogContent finalFocus={finalFocus}>
      <AlertDialogHeader>
        <AlertDialogTitle>{count ? `“${name}” is used by ${policies}` : `Remove “${name}”?`}</AlertDialogTitle>
        <AlertDialogDescription>{count
          ? `Take the label off ${count === 1 ? 'that policy' : 'those policies'} first. Then you can remove it here.`
          : 'This removes the label from your library. No policies use it.'}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{count ? 'Close' : 'Cancel'}</AlertDialogCancel>
        {count
          ? <Button onClick={onBrowse}>View {policies}</Button>
          : <Button variant="destructive" disabled={isRemoving} onClick={onRemove}>{isRemoving ? 'Removing…' : 'Remove label'}</Button>}
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
