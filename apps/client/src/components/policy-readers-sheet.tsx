import { Circle, CircleCheck, X } from 'lucide-react'
import { toast } from 'sonner'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { LoadingStatus } from '@/components/ui/loading-status'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { SheetGrab } from '@/components/shell/sheet-grab'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import type { Policy, PolicyReadConfirmationsReport, PolicyReaderEntry } from '@/libs/policies'
import type { PolicyReadRemindOutcome } from '@/libs/policies/hooks'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { formatReadDate, readConfirmationVersion } from '@/libs/policies/read-confirmation'
import { roleLabels } from '@/libs/workspaces/permissions'
import type { WorkspaceRole } from '@/libs/workspaces/types'

function formatRoleLabel(role: string): string {
  return roleLabels[role as WorkspaceRole] ?? role
}

function formatPeople(count: number): string {
  return count === 1 ? '1 person' : `${count} people`
}

function formatLastConfirmedDay(value: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  return sameDay ? 'today' : formatReadDate(value)
}

function ReaderRow({
  entry,
  confirmed,
  currentVersion,
}: {
  entry: PolicyReaderEntry
  confirmed: boolean
  currentVersion: number
}) {
  const showPreviousVersion = !confirmed && entry.confirmedVersion !== null && entry.confirmedVersion < currentVersion
  return (
    <div className="policy-readers-person">
      <Avatar name={entry.displayName} src={entry.avatarUrl} size={32} />
      <div className="policy-readers-person-copy">
        <b title={entry.displayName}>{entry.displayName}</b>
        <small>{formatRoleLabel(entry.role)}</small>
      </div>
      {confirmed && entry.confirmedAt ? (
        <time dateTime={entry.confirmedAt}>{formatReadDate(entry.confirmedAt)}</time>
      ) : showPreviousVersion ? (
        <span className="policy-readers-meta">Read v{entry.confirmedVersion}</span>
      ) : null}
    </div>
  )
}

export type PolicyReadersSheetProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  policy: Policy
  report: PolicyReadConfirmationsReport | undefined
  isLoading: boolean
  isError: boolean
  offline: boolean
  isReminding: boolean
  remindedToday: boolean
  onRetry: () => void
  onRemind: () => Promise<PolicyReadRemindOutcome>
}

export function PolicyReadersSheet({
  open,
  onOpenChange,
  policy,
  report,
  isLoading,
  isError,
  offline,
  isReminding,
  remindedToday,
  onRetry,
  onRemind,
}: PolicyReadersSheetProps) {
  const isPhone = useIsMobile()
  const currentVersion = readConfirmationVersion(policy)
  const matchingReport = report && report.readConfirmationVersion === currentVersion ? report : undefined
  const version = currentVersion
  const displayName = formatPolicyDisplayName(policy.name)
  const pendingCount = matchingReport?.pending.length ?? 0
  const confirmedCount = matchingReport?.confirmed.length ?? 0
  const allRead = Boolean(matchingReport && matchingReport.totalCount > 0 && pendingCount === 0)
  const lastConfirmed = allRead && matchingReport ? matchingReport.confirmed[0] ?? null : null
  const lastConfirmedDay = lastConfirmed ? formatLastConfirmedDay(lastConfirmed.confirmedAt) : ''
  const showFooter = Boolean(matchingReport && matchingReport.required && matchingReport.status === 'active' && pendingCount > 0)
  const showLoading = isLoading || Boolean(report && !matchingReport && !isError)

  async function handleRemind() {
    const outcome = await onRemind()
    if (outcome.kind === 'busy') return
    if (outcome.kind === 'sent') {
      toast.success(`Reminder sent to ${formatPeople(outcome.result.remindedCount)}`)
      return
    }
    if (outcome.kind === 'cooldown') {
      toast.info(outcome.message)
      return
    }
    if (outcome.kind === 'nobody') {
      onRetry()
      return
    }
    toast.error(outcome.message)
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side={isPhone ? 'bottom' : 'right'}
        showCloseButton={false}
        aria-label="Who has read this"
        className={`policy-readers-sheet${isPhone ? ' is-phone' : ''}`}
      >
        {isPhone ? <SheetGrab onDismiss={() => onOpenChange(false)} /> : null}
        <div className="policy-readers-head">
          <div className="policy-readers-head-copy">
            <SheetTitle>Who has read this</SheetTitle>
            <SheetDescription>
              {displayName}, version {version}
            </SheetDescription>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Close"
            onClick={() => onOpenChange(false)}
          >
            <X aria-hidden="true" />
          </Button>
        </div>

        <div className="policy-readers-body">
          {showLoading ? (
            <LoadingStatus className="policy-readers-skeleton" label="Loading who has read this">
              {[0, 1, 2, 3, 4, 5].map((index) => (
                <Skeleton key={index} className="h-8 w-full" />
              ))}
            </LoadingStatus>
          ) : isError && !matchingReport ? (
            <div className="policy-readers-center">
              <StateView
                kind="error"
                size="section"
                title="We couldn’t load this list"
                description="Check your connection, then try again."
                action={{ label: 'Try again', onClick: onRetry }}
              />
            </div>
          ) : matchingReport ? (
            <>
              {isError ? (
                <StateNotice
                  kind="error"
                  message="Couldn’t refresh this list."
                  action={{ label: 'Try again', onClick: onRetry }}
                />
              ) : null}

              {allRead ? (
                <div className="policy-readers-all">
                  <StateView
                    kind="done"
                    size="section"
                    title={`Everyone has read version ${matchingReport.readConfirmationVersion}`}
                    description={
                      lastConfirmed && lastConfirmedDay
                        ? `All ${formatPeople(matchingReport.totalCount)} confirmed. The last one was ${lastConfirmed.displayName}, ${lastConfirmedDay}.`
                        : `All ${formatPeople(matchingReport.totalCount)} confirmed.`
                    }
                  />
                </div>
              ) : (
                <>
                  <h3 className="policy-readers-group">
                    <Circle aria-hidden="true" />
                    Not yet <span>{pendingCount}</span>
                  </h3>
                  {matchingReport.pending.map((entry) => (
                    <ReaderRow
                      key={entry.userId}
                      entry={entry}
                      confirmed={false}
                      currentVersion={matchingReport.readConfirmationVersion}
                    />
                  ))}
                </>
              )}

              <h3 className="policy-readers-group is-done">
                <CircleCheck aria-hidden="true" />
                Read <span>{confirmedCount}</span>
              </h3>
              {matchingReport.confirmed.map((entry) => (
                <ReaderRow
                  key={entry.userId}
                  entry={entry}
                  confirmed
                  currentVersion={matchingReport.readConfirmationVersion}
                />
              ))}
            </>
          ) : null}
        </div>

        {showFooter ? (
          <div className="policy-readers-foot">
            {remindedToday ? (
              <span>Reminded today. You can remind them again tomorrow.</span>
            ) : (
              <>
                <span>They get a notification in Zentra.</span>
                <Button
                  type="button"
                  className="primary-action"
                  disabled={offline || isReminding}
                  onClick={() => void handleRemind()}
                >
                  {isReminding ? 'Sending…' : `Remind ${formatPeople(pendingCount)}`}
                </Button>
              </>
            )}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
