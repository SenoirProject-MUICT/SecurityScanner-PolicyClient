import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router'
import { toast } from 'sonner'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsUnavailableNotice } from '@/components/settings-unavailable-notice'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Switch } from '@/components/ui/switch'
import { useReviewSettings } from '@/libs/scan-reviews/hooks'

/** `ready` once what sits above has loaded, so a link to the switch lands where it stays. */
export function ApprovalSetting({ canManage, ready }: { canManage: boolean; ready: boolean }) {
  const { settings, failed, refetch, save } = useReviewSettings()
  const row = useRef<HTMLDivElement>(null)
  const { hash } = useLocation()
  const linked = hash === '#self-approval' && ready && Boolean(settings)
  useEffect(() => {
    if (!linked) return
    const control = row.current?.querySelector<HTMLElement>('[role="switch"]')
    control?.scrollIntoView({ block: 'center' })
    control?.focus({ preventScroll: true })
  }, [linked])

  if (!settings) return failed
    ? <SettingsUnavailableNotice message="The pull request approval setting couldn’t be loaded right now." onRetry={() => void refetch()} />
    : <LoadingStatus label="Loading pull request approval setting"><Skeleton className="loading-detail-copy" /></LoadingStatus>

  const checked = save.isPending ? save.variables : settings.allow_self_approval
  return <div ref={row}>
    <SettingsRow label="Let people approve their own pull requests" help="When off, someone other than the author has to mark a pull request safe." helpId="self-approval-help" htmlFor="self-approval">
      <div className="policy-review-control">
        <Switch id="self-approval" checked={checked} readOnly={!canManage || save.isPending} aria-describedby={canManage ? 'self-approval-help' : 'self-approval-help self-approval-permission'} onCheckedChange={(next) => save.mutate(next, { onError: (error) => toast.error(error.message) })} />
        <span aria-hidden="true">{checked ? 'On' : 'Off'}</span>
      </div>
      {!canManage && <p className="policy-review-note" id="self-approval-permission">Only the workspace owner can change this.</p>}
    </SettingsRow>
  </div>
}
