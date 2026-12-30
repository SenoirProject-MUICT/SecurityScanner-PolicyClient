import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { Circle, CircleCheck, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import i18n from '@/libs/i18n'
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

function formatRoleLabel(role: string, language?: string): string {
  const t = i18n.getFixedT<'policies'>(language ?? i18n.language, 'policies')
  if (role === 'owner') return t('roles.owner')
  if (role === 'security_admin') return t('roles.securityAdmin')
  if (role === 'reviewer') return t('roles.reviewer')
  return role
}

function formatPeople(count: number, language?: string): string {
  const t = i18n.getFixedT<'policies'>(language ?? i18n.language, 'policies')
  return count === 1 ? t('policyDetail.common.peopleOne') : t('policyDetail.common.peopleOther', { n: count })
}

function formatLastConfirmedDay(value: string | null, language?: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  return sameDay ? i18n.getFixedT<'policies'>(language ?? i18n.language, 'policies')('policyDetail.spine.days.today') : formatReadDate(value)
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
  const { t, i18n } = useTranslation('policies')
  const showPreviousVersion = !confirmed && entry.confirmedVersion !== null && entry.confirmedVersion < currentVersion
  return (
    <div className="policy-readers-person">
      <Avatar name={entry.displayName} src={entry.avatarUrl} size={32} />
      <div className="policy-readers-person-copy">
        <b title={entry.displayName}>{entry.displayName}</b>
        <small>{formatRoleLabel(entry.role, i18n.language)}</small>
      </div>
      {confirmed && entry.confirmedAt ? (
        <time dateTime={entry.confirmedAt}>{formatReadDate(entry.confirmedAt)}</time>
      ) : showPreviousVersion ? (
        <span className="policy-readers-meta">{t('policyDetail.readers.readVersion', { version: entry.confirmedVersion })}</span>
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
  const { t, i18n } = useTranslation('policies')
  const { t: tCommon } = useTranslation('common')
  const isPhone = useIsMobile()
  const currentVersion = readConfirmationVersion(policy)
  const matchingReport = report && report.readConfirmationVersion === currentVersion ? report : undefined
  const version = currentVersion
  const displayName = formatPolicyDisplayName(policy.name)
  const pendingCount = matchingReport?.pending.length ?? 0
  const confirmedCount = matchingReport?.confirmed.length ?? 0
  const allRead = Boolean(matchingReport && matchingReport.totalCount > 0 && pendingCount === 0)
  const lastConfirmed = allRead && matchingReport ? matchingReport.confirmed[0] ?? null : null
  const lastConfirmedDay = lastConfirmed ? formatLastConfirmedDay(lastConfirmed.confirmedAt, i18n.language) : ''
  const showFooter = Boolean(matchingReport && matchingReport.required && matchingReport.status === 'active' && pendingCount > 0)
  const showLoading = isLoading || Boolean(report && !matchingReport && !isError)
  const showSkeleton = useLoadingIndicator(showLoading)

  async function handleRemind() {
    const outcome = await onRemind()
    if (outcome.kind === 'busy') return
    if (outcome.kind === 'sent') {
      toast.success(t('policyDetail.readers.reminderSent', { people: formatPeople(outcome.result.remindedCount, i18n.language) }))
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
        aria-label={t('policyDetail.readers.title')}
        className={`policy-readers-sheet${isPhone ? ' is-phone' : ''}`}
      >
        {isPhone ? <SheetGrab /> : null}
        <div className="policy-readers-head">
          <div className="policy-readers-head-copy">
            <SheetTitle>{t('policyDetail.readers.title')}</SheetTitle>
            <SheetDescription>
              {t('policyDetail.readers.subtitle', { name: displayName, version })}
            </SheetDescription>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={tCommon('actions.close')}
            onClick={() => onOpenChange(false)}
          >
            <X aria-hidden="true" />
          </Button>
        </div>

        <div className="policy-readers-body">
          {showLoading || showSkeleton ? (
            <LoadingStatus visible={showSkeleton} className="policy-readers-skeleton" label={t('policyDetail.readers.loading')}>
              {[0, 1, 2, 3, 4, 5].map((index) => (
                <Skeleton key={index} className="h-8 w-full" />
              ))}
            </LoadingStatus>
          ) : isError && !matchingReport ? (
            <div className="policy-readers-center">
              <StateView
                kind="error"
                size="section"
                title={t('policyDetail.readers.loadTitle')}
                description={t('policyDetail.readers.loadDescription')}
                action={{ label: t('policyDetail.common.tryAgain'), onClick: onRetry }}
              />
            </div>
          ) : matchingReport ? (
            <>
              {isError ? (
                <StateNotice
                  kind="error"
                  message={t('policyDetail.readers.refreshFailed')}
                  action={{ label: t('policyDetail.common.tryAgain'), onClick: onRetry }}
                />
              ) : null}

              {allRead ? (
                <div className="policy-readers-all">
                  <StateView
                    kind="done"
                    size="section"
                    title={t('policyDetail.readers.allRead', { version: matchingReport.readConfirmationVersion })}
                    description={
                      lastConfirmed && lastConfirmedDay
                        ? t('policyDetail.readers.confirmedAllLast', { people: formatPeople(matchingReport.totalCount, i18n.language), name: lastConfirmed.displayName, day: lastConfirmedDay })
                        : t('policyDetail.readers.confirmedAll', { people: formatPeople(matchingReport.totalCount, i18n.language) })
                    }
                  />
                </div>
              ) : (
                <>
                  <h3 className="policy-readers-group">
                    <Circle aria-hidden="true" />
                    {t('policyDetail.readers.notYet')} <span>{pendingCount}</span>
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
                {t('policyDetail.readers.readGroup')} <span>{confirmedCount}</span>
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
              <span>{t('policyDetail.readers.remindedToday')}</span>
            ) : (
              <>
                <span>{t('policyDetail.readers.notify')}</span>
                <Button
                  type="button"
                  className="primary-action"
                  disabled={offline || isReminding}
                  onClick={() => void handleRemind()}
                >
                  {isReminding ? t('policyDetail.readers.sending') : t('policyDetail.readers.remind', { people: formatPeople(pendingCount, i18n.language) })}
                </Button>
              </>
            )}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
