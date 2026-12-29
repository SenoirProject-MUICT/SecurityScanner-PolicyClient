import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { trainingApi, trainingKey, type RetentionDays } from '@/libs/training-data/api'
import { useAuth } from '@/stores/auth-store'
import { SettingsPageHeader } from './settings-page-header'
import { sectionDescriptionText, sectionTitleText } from './sections'
import '../training-data/training-data.css'

const options = [
  { value: 30, label: 'workspace.trainingRetention.option30' },
  { value: 90, label: 'workspace.trainingRetention.option90' },
  { value: 365, label: 'workspace.trainingRetention.option365' },
  { value: null, label: 'workspace.trainingRetention.forever' },
] as const

export function TrainingRetentionSection({ workspaceId, canEdit }: { workspaceId: string; canEdit: boolean }) {
  const { t } = useTranslation('settings')
  const { user } = useAuth()
  const key = [...trainingKey(workspaceId, user?.id ?? ''), 'retention'] as const
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => trainingApi.retention(workspaceId, signal) })

  return <>
    <SettingsPageHeader title={sectionTitleText('training-data', t)} description={sectionDescriptionText('training-data', t)} />
    {query.data
      ? <RetentionForm workspaceId={workspaceId} userId={user?.id ?? ''} current={query.data.retention_days} canEdit={canEdit} />
      : query.isPending
        ? <Skeleton className="h-28 w-full" aria-label={t('workspace.trainingRetention.loading')} role="status" />
        : <StateView kind="error" size="section" title={t('workspace.trainingRetention.loadError')} action={{ label: t('workspace.trainingRetention.tryAgain'), onClick: () => void query.refetch() }} />}
  </>
}

function RetentionForm({ workspaceId, userId, current, canEdit }: { workspaceId: string; userId: string; current: RetentionDays; canEdit: boolean }) {
  const { t } = useTranslation('settings')
  const id = useId()
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<RetentionDays>()
  const [confirm, setConfirm] = useState(false)
  const selected = draft === undefined ? current : draft
  const changed = selected !== current
  const shortensRetention = selected !== null && (current === null || selected < current)
  const key = trainingKey(workspaceId, userId)
  // Save and Cancel leave the page once nothing differs, so focus goes back to the chosen period.
  const focusChoice = () => document.querySelector<HTMLInputElement>(`input[name="${id}"]:checked`)
  const discard = () => {
    setDraft(undefined)
    save.reset()
    requestAnimationFrame(() => focusChoice()?.focus())
  }
  const save = useMutation({
    mutationFn: (days: RetentionDays) => trainingApi.saveRetention(workspaceId, days),
    onSuccess: (settings) => {
      queryClient.setQueryData([...key, 'retention'], settings)
      setDraft(undefined)
      setConfirm(false)
      requestAnimationFrame(() => focusChoice()?.focus())
      toast.success(t('workspace.trainingRetention.saved'))
    },
  })

  return <section className="training-retention">
    <h2 id={`${id}-title`}>{t('workspace.trainingRetention.heading')}</h2>
    <p id={`${id}-help`}>{t('workspace.trainingRetention.help')}</p>
    {canEdit
      ? <>
        <div role="radiogroup" aria-labelledby={`${id}-title`} aria-describedby={`${id}-help`} className="training-retention-choices">
          {options.map(({ value, label }) => <label key={label}>
            <input type="radio" name={id} checked={selected === value} disabled={save.isPending} onChange={() => {
              save.reset()
              setDraft(value)
            }} />
            <span>{t(label)}</span>
          </label>)}
        </div>
        <AlertDialog open={confirm} onOpenChange={(open) => { if (!save.isPending) { setConfirm(open); save.reset() } }}>
          {changed && <div className="training-retention-actions">
            <Button id={`${id}-save`} className="primary-action" disabled={save.isPending} onClick={() => {
              if (shortensRetention) setConfirm(true)
              else save.mutate(selected)
            }}>{save.isPending ? t('workspace.trainingRetention.saving') : t('workspace.trainingRetention.saveChanges')}</Button>
            <Button variant="ghost" disabled={save.isPending} onClick={discard}>{t('workspace.trainingRetention.cancel')}</Button>
          </div>}
          <AlertDialogContent finalFocus={() => document.getElementById(`${id}-save`) ?? focusChoice() ?? false}>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('workspace.trainingRetention.deleteTitle')}</AlertDialogTitle>
              <AlertDialogDescription>{t('workspace.trainingRetention.deleteBody', { days: selected ?? '' })}</AlertDialogDescription>
            </AlertDialogHeader>
            {save.isError && <StateNotice kind="error" message={t('workspace.trainingRetention.saveFailed')} />}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={save.isPending}>{t('workspace.trainingRetention.cancel')}</AlertDialogCancel>
              <AlertDialogAction disabled={save.isPending || !shortensRetention} onClick={() => save.mutate(selected)}>{save.isPending ? t('workspace.trainingRetention.saving') : t('workspace.trainingRetention.keepDays', { days: selected ?? '' })}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </>
      : <>
        <strong>{current === null ? t('workspace.trainingRetention.foreverDefault') : t('workspace.trainingRetention.days', { days: current })}</strong>
        <p>{t('workspace.trainingRetention.ownerOnly')}</p>
      </>}
    {save.isError && !confirm && <StateNotice kind="error" message={t('workspace.trainingRetention.saveFailed')} />}
  </section>
}
