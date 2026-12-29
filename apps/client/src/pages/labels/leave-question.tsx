import { useBlocker } from 'react-router'
import { useTranslation } from 'react-i18next'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'

const openLabelIn = (location: { search: string }) => new URLSearchParams(location.search).get('label')

/**
 * Asks before Back drops what was typed. It is registered with the form or sheet, not with the first change: registering
 * takes two effects, and a quick Back would slip past. The router honours one blocker at a time; Settings, opening
 * over the form, registers later and takes over while it has changes.
 */
export function LeaveQuestion({ hasChanges }: { hasChanges: () => boolean }) {
  const { t } = useTranslation('policies')
  const blocker = useBlocker(({ currentLocation, nextLocation, historyAction }) => historyAction === 'POP' && hasChanges()
    && (currentLocation.pathname !== nextLocation.pathname || openLabelIn(currentLocation) !== openLabelIn(nextLocation)))

  return <AlertDialog open={blocker.state === 'blocked'} onOpenChange={(open) => { if (!open) blocker.reset?.() }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{t('labels.leave.title')}</AlertDialogTitle>
        <AlertDialogDescription>{t('labels.leave.body')}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{t('labels.leave.keepEditing')}</AlertDialogCancel>
        <AlertDialogAction variant="destructive" onClick={() => blocker.proceed?.()}>{t('labels.leave.discard')}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
