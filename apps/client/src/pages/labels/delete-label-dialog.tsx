import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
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
  const { t } = useTranslation('policies')
  const { t: tCommon } = useTranslation('common')
  const cancel = useRef<HTMLButtonElement>(null)
  const { name, policies } = entry
  const count = policies.length

  return <AlertDialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
    <AlertDialogContent className="labels-window" initialFocus={cancel} finalFocus={finalFocus}>
      <AlertDialogHeader>
        <AlertDialogTitle>{t('labels.delete.title', { name })}</AlertDialogTitle>
        <AlertDialogDescription>{count === 0
          ? t('labels.delete.bodyNone')
          : count === 1 ? t('labels.delete.bodyOne') : t('labels.delete.bodyMany', { n: count })}</AlertDialogDescription>
      </AlertDialogHeader>
      {count > 0 && <>
        <ul className="labels-window-names">
          {policies.slice(0, NAMED).map((policy) => <li key={policy.id}><PolicyStatusMark status={getPolicyLifecycle(policy)} /><span>{formatPolicyDisplayName(policy.name)}</span></li>)}
          {count > NAMED && <li>{t('labels.delete.andMore', { n: count - NAMED })}</li>}
        </ul>
        <p className="labels-window-text">{t('labels.delete.undoNote')}</p>
      </>}
      <LabelWindowError message={error} />
      <AlertDialogFooter>
        {count > 0 && onMerge && <button type="button" className="labels-form-link labels-window-instead" disabled={isSaving} onClick={onMerge}>{t('labels.delete.mergeInstead')}</button>}
        <AlertDialogCancel ref={cancel} disabled={isSaving}>{tCommon('actions.cancel')}</AlertDialogCancel>
        <Button variant="destructive" disabled={isSaving} onClick={onDelete}>{isSaving ? t('labels.delete.deleting') : t('labels.common.deleteLabel')}</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
