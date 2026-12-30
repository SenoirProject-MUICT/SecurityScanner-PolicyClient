import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { LoadingStatus } from '@/components/ui/loading-status'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { useScannerSettings, useUpdateScannerSettings } from '@/libs/scanner/hooks'
import type { ScannerRepository, ScannerSettings, ScannerSettingsPatch } from '@/libs/scanner'
import { formatAsOf } from '@/libs/repositories/format'

type Props = { repository: ScannerRepository; open: boolean; onOpenChange: (open: boolean) => void; canEdit: boolean }

export function ScannerSettingsSheet({ repository, open, onOpenChange, canEdit }: Props) {
  const { t } = useTranslation('reviews')
  const { settings, isLoading, error, refetch } = useScannerSettings(repository, open)
  const isMobile = useIsMobile()
  return <Sheet open={open} onOpenChange={onOpenChange}>
    <SheetContent side={isMobile ? 'bottom' : 'right'} aria-label={t('scanner.settings.title')} className="max-h-dvh overflow-y-auto sm:max-w-md">
      <SheetHeader>
        <SheetTitle>{t('scanner.settings.title')}</SheetTitle>
        <SheetDescription className="[overflow-wrap:anywhere]">{repository.name}{canEdit ? '' : ` · ${t('scanner.settings.readOnly')}`}</SheetDescription>
      </SheetHeader>
      <LoadingStatus active={isLoading} label={t('scanner.settings.loading')} className="flex flex-col gap-4 px-4"><Skeleton className="h-16 w-full" /><Skeleton className="h-9 w-full" /><Skeleton className="h-9 w-full" /></LoadingStatus>
      {error && !settings && <div className="flex flex-col items-start gap-2 px-4"><p className="text-[var(--danger-text)]">{error}</p><Button variant="outline" className="max-sm:h-11" onClick={() => void refetch()}>{t('repositories.tryAgain')}</Button></div>}
      {settings && <SettingsForm key={settings.trust_change?.changed_at ?? 'initial'} repository={repository} settings={settings} canEdit={canEdit} onDone={() => onOpenChange(false)} />}
    </SheetContent>
  </Sheet>
}

function SettingsForm({ repository, settings, canEdit, onDone }: { repository: ScannerRepository; settings: ScannerSettings; canEdit: boolean; onDone: () => void }) {
  const { t } = useTranslation('reviews')
  const { save, isSaving, error } = useUpdateScannerSettings(repository)
  // The values the fields started from. A refetch can change `settings`, but never what this editor touched.
  const [initial] = useState(settings)
  const [trust, setTrust] = useState(initial.trust_default_branch_only)
  const [workflow, setWorkflow] = useState(initial.workflow_path_override ?? '')
  const [checkName, setCheckName] = useState(initial.check_name ?? '')
  const change = settings.trust_change

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    try {
      // Only what this editor changed is sent, so a stale value never overwrites someone else's edit.
      const patch: ScannerSettingsPatch = {}
      if (trust !== initial.trust_default_branch_only) patch.trust_default_branch_only = trust
      if ((workflow.trim() || null) !== initial.workflow_path_override) patch.workflow_path_override = workflow.trim() || null
      if ((checkName.trim() || null) !== initial.check_name) patch.check_name = checkName.trim() || null
      if (Object.keys(patch).length > 0) await save(patch)
      onDone()
    } catch { /* the message shows under the form */ }
  }

  return <form onSubmit={(event) => void submit(event)} className="flex min-h-0 flex-1 flex-col gap-5 px-4">
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <Label htmlFor="scanner-trust" className="text-sm font-medium">{t('scanner.settings.trust')}</Label>
        <p className="mt-1 text-muted-foreground">{t('scanner.settings.trustBody')}</p>
        {change && <p className="mt-2 text-xs text-muted-foreground">{t('scanner.settings.changedBy', { name: change.changed_by_name ?? t('scanner.settings.someone'), date: formatAsOf(change.changed_at) })}</p>}
      </div>
      <Switch id="scanner-trust" aria-label={t('scanner.settings.trust')} checked={trust} onCheckedChange={setTrust} disabled={!canEdit} className="mt-1" />
    </div>
    <div className="flex flex-col gap-4">
      <p className="text-sm font-medium">{t('scanner.settings.detectedNames')} <span className="font-normal text-muted-foreground">{t('scanner.settings.detectedHint')}</span></p>
      <div className="flex flex-col gap-1.5"><Label htmlFor="scanner-workflow">{t('scanner.settings.workflowFile')}</Label>
        <Input id="scanner-workflow" className="font-mono max-sm:h-11 max-sm:text-base" placeholder=".github/workflows/skillscan.yml" value={workflow} onChange={(event) => setWorkflow(event.target.value)} disabled={!canEdit} /></div>
      <div className="flex flex-col gap-1.5"><Label htmlFor="scanner-check">{t('scanner.settings.checkName')}</Label>
        <Input id="scanner-check" className="font-mono max-sm:h-11 max-sm:text-base" placeholder="skillscan" value={checkName} onChange={(event) => setCheckName(event.target.value)} disabled={!canEdit} /></div>
      <div className="flex flex-col gap-1.5"><Label htmlFor="scanner-record">{t('scanner.settings.recordName')}</Label>
        <Input id="scanner-record" className="font-mono max-sm:h-11 max-sm:text-base" value={settings.artifact_name} readOnly disabled /></div>
    </div>
    {error && <p role="alert" className="text-[var(--danger-text)] [overflow-wrap:anywhere]">{error}</p>}
    {canEdit && <SheetFooter className="mt-auto px-0"><Button type="submit" disabled={isSaving} className="max-sm:h-11">{isSaving ? t('scanner.settings.saving') : t('scanner.settings.save')}</Button></SheetFooter>}
  </form>
}
