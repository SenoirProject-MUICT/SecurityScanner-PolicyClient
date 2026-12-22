import { useState } from 'react'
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
  const { settings, isLoading, error, refetch } = useScannerSettings(repository, open)
  const isMobile = useIsMobile()
  return <Sheet open={open} onOpenChange={onOpenChange}>
    <SheetContent side={isMobile ? 'bottom' : 'right'} aria-label="Scanner settings" className="max-h-dvh overflow-y-auto sm:max-w-md">
      <SheetHeader>
        <SheetTitle>Scanner settings</SheetTitle>
        <SheetDescription className="[overflow-wrap:anywhere]">{repository.name}{canEdit ? '' : ' · Only owners and security admins can change these'}</SheetDescription>
      </SheetHeader>
      {isLoading && <LoadingStatus label="Loading scanner settings" className="flex flex-col gap-4 px-4"><Skeleton className="h-16 w-full" /><Skeleton className="h-9 w-full" /><Skeleton className="h-9 w-full" /></LoadingStatus>}
      {error && !settings && <div className="flex flex-col items-start gap-2 px-4"><p className="text-[var(--danger-text)]">{error}</p><Button variant="outline" className="max-sm:h-11" onClick={() => void refetch()}>Try again</Button></div>}
      {settings && <SettingsForm key={settings.trust_change?.changed_at ?? 'initial'} repository={repository} settings={settings} canEdit={canEdit} onDone={() => onOpenChange(false)} />}
    </SheetContent>
  </Sheet>
}

function SettingsForm({ repository, settings, canEdit, onDone }: { repository: ScannerRepository; settings: ScannerSettings; canEdit: boolean; onDone: () => void }) {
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
        <Label htmlFor="scanner-trust" className="text-sm font-medium">Trust only the main-branch workflow</Label>
        <p className="mt-1 text-muted-foreground">Results from a pull request that changes the scanner workflow, from a fork, or from a workflow that only exists on the pull request’s branch are shown as Advisory and never reach the review queue. Recommended.</p>
        {change && <p className="mt-2 text-xs text-muted-foreground">Changed by {change.changed_by_name ?? 'someone'} on {formatAsOf(change.changed_at)}</p>}
      </div>
      <Switch id="scanner-trust" aria-label="Trust only the main-branch workflow" checked={trust} onCheckedChange={setTrust} disabled={!canEdit} className="mt-1" />
    </div>
    <div className="flex flex-col gap-4">
      <p className="text-sm font-medium">Detected names <span className="font-normal text-muted-foreground">· change only if detection is wrong</span></p>
      <div className="flex flex-col gap-1.5"><Label htmlFor="scanner-workflow">Workflow file</Label>
        <Input id="scanner-workflow" className="font-mono max-sm:h-11 max-sm:text-base" placeholder=".github/workflows/skillscan.yml" value={workflow} onChange={(event) => setWorkflow(event.target.value)} disabled={!canEdit} /></div>
      <div className="flex flex-col gap-1.5"><Label htmlFor="scanner-check">Check name</Label>
        <Input id="scanner-check" className="font-mono max-sm:h-11 max-sm:text-base" placeholder="skillscan" value={checkName} onChange={(event) => setCheckName(event.target.value)} disabled={!canEdit} /></div>
      <div className="flex flex-col gap-1.5"><Label htmlFor="scanner-record">Scan record name</Label>
        <Input id="scanner-record" className="font-mono max-sm:h-11 max-sm:text-base" value={settings.artifact_name} readOnly disabled /></div>
    </div>
    {error && <p role="alert" className="text-[var(--danger-text)] [overflow-wrap:anywhere]">{error}</p>}
    {canEdit && <SheetFooter className="mt-auto px-0"><Button type="submit" disabled={isSaving} className="max-sm:h-11">{isSaving ? 'Saving…' : 'Save'}</Button></SheetFooter>}
  </form>
}
