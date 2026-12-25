import { useRef } from 'react'
import { PolicyStatusMark } from '@/components/policy-status-badge'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { getPolicyLifecycle } from '@/libs/policies'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { LabelWindowError, type LabelWindowProps } from './label-window'
import type { LabelEntry } from './types'

const NAMED = 3

type Props = LabelWindowProps & {
  entry: LabelEntry
  onDelete: () => void
  /** Missing when there is nothing to merge into. */
  onMerge?: () => void
}

export function DeleteLabelDialog({ open, entry, isSaving, error, onClose, onDelete, onMerge, finalFocus }: Props) {
  const cancel = useRef<HTMLButtonElement>(null)
  const { name, policies } = entry
  const count = policies.length

  return <AlertDialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
    <AlertDialogContent className="labels-window" initialFocus={cancel} finalFocus={finalFocus}>
      <AlertDialogHeader>
        <AlertDialogTitle>Delete “{name}”?</AlertDialogTitle>
        <AlertDialogDescription>{count === 0
          ? 'No policies use it. You can’t undo this.'
          : `${count === 1 ? 'One policy loses this label. The policy itself stays' : `${count} policies lose this label. The policies themselves stay`}, and anything approved stays approved.`}</AlertDialogDescription>
      </AlertDialogHeader>
      {count > 0 && <>
        <ul className="labels-window-names">
          {policies.slice(0, NAMED).map((policy) => <li key={policy.id}><PolicyStatusMark status={getPolicyLifecycle(policy)} /><span>{formatPolicyDisplayName(policy.name)}</span></li>)}
          {count > NAMED && <li>and {count - NAMED} more</li>}
        </ul>
        <p className="labels-window-text">You can’t undo this.</p>
      </>}
      <LabelWindowError message={error} />
      <AlertDialogFooter>
        {count > 0 && onMerge && <button type="button" className="labels-form-link labels-window-instead" disabled={isSaving} onClick={onMerge}>Merge it instead</button>}
        <AlertDialogCancel ref={cancel} disabled={isSaving}>Cancel</AlertDialogCancel>
        <Button variant="destructive" disabled={isSaving} onClick={onDelete}>{isSaving ? 'Deleting…' : 'Delete label'}</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
