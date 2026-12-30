import { useLoadingIndicator } from '@/libs/hooks/use-loading-indicator'
import { useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from '@/libs/i18n'
import { ArrowUpRight, ChevronLeft, ChevronRight } from 'lucide-react'
import { compareNames, compareText, formatMonthDayYear, formatMonthLong, formatMonthYear, formatWeekdayShort } from '@/libs/format'
import { useWorkspaceNavigate } from '@/libs/workspaces/navigation'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { usePolicies } from '@/libs/policies/hooks'
import { PolicyLabelBadge } from '@/components/policy-label-badge'
import { PolicyStatusBadge } from '@/components/policy-status-badge'
import { useWorkspaceSettings } from '@/libs/workspace-settings/hooks'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadingStatus } from '@/components/ui/loading-status'
import { getPolicyLifecycle, toDateKey, type Policy } from '@/libs/policies'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { Select } from '@base-ui/react/select'
import { popupMotion } from '@/libs/popup-motion'

const WEEKDAYS = Array.from({ length: 7 }, (_, index) => formatWeekdayShort(new Date(2024, 0, index + 7)))
const SCHEDULE_STATUS_KEY = {
  active: 'policySchedule.statusWord.active',
  scheduled: 'policySchedule.statusWord.scheduled',
  pending: 'policySchedule.statusWord.pending',
  rejected: 'policySchedule.statusWord.rejected',
  draft: 'policySchedule.statusWord.draft',
  inactive: 'policySchedule.statusWord.inactive',
} as const
const LIFECYCLE_LABEL_KEY = {
  active: 'status.lifecycle.active',
  scheduled: 'status.lifecycle.scheduled',
  pending: 'status.lifecycle.pending',
  rejected: 'status.lifecycle.rejected',
  draft: 'status.lifecycle.draft',
  inactive: 'status.lifecycle.inactive',
} as const

export function PolicySchedule({ isLoading = false, announceLoading = true, variant = 'default', onViewPolicies, policies: providedPolicies }: { isLoading?: boolean; announceLoading?: boolean; variant?: 'default' | 'page'; onViewPolicies?: () => void; policies?: Policy[] }) {
  const { t, i18n } = useTranslation('policies')
  const { policies: workspacePolicies } = usePolicies()
  const policies = providedPolicies ?? workspacePolicies
  const navigate = useWorkspaceNavigate()
  const [viewMonth, setViewMonth] = useState(() => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth(), 1) })
  const [selectedPolicyId, setSelectedPolicyId] = useState<string | null>(null)
  const { reviewEnabled } = useWorkspaceSettings()
  const today = startOfDay(new Date())
  const todayKey = toDateKey(today)
  const monthStart = viewMonth
  const monthEnd = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0)
  const visibleStart = addDays(monthStart, -monthStart.getDay())
  const visibleDayCount = Math.ceil((monthStart.getDay() + monthEnd.getDate()) / 7) * 7
  const visibleDays = Array.from({ length: visibleDayCount }, (_, index) => addDays(visibleStart, index))
  const weeks = Array.from({ length: visibleDayCount / 7 }, (_, index) => visibleDays.slice(index * 7, index * 7 + 7))
  const firstDay = toDateKey(visibleDays[0])
  const lastDay = toDateKey(visibleDays[visibleDays.length - 1])
  const scheduledPolicies = policies
    .filter((policy) => (policy.effectiveFrom || policy.effectiveUntil) && overlapsMonth(policy, firstDay, lastDay))
    .sort((left, right) => compareText(left.effectiveFrom ?? firstDay, right.effectiveFrom ?? firstDay) || compareNames(left.name, right.name))
  const monthLabel = formatMonthYear(monthStart)
  const years = Array.from({ length: 21 }, (_, index) => today.getFullYear() - 10 + index)
  const months = Array.from({ length: 12 }, (_, index) => ({ value: String(index), label: formatMonthLong(new Date(2024, index, 1)) }))
  const selectMonth = (month: string | null) => { if (month !== null) setViewMonth(new Date(viewMonth.getFullYear(), Number(month), 1)) }
  const selectYear = (year: string | null) => { if (year !== null) setViewMonth(new Date(Number(year), viewMonth.getMonth(), 1)) }
  const shiftMonth = (amount: number) => setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() + amount, 1))
  const selectedPolicy = policies.find((policy) => policy.id === selectedPolicyId)

  const showLoading = useLoadingIndicator(isLoading)
  return <Card className={`schedule-card${variant === 'page' ? ' is-page' : ''}`}>
    <CardHeader className="schedule-heading">
      <div><CardTitle>{t('policySchedule.title')}</CardTitle><CardDescription>{t('policySchedule.description')}</CardDescription></div>
      <div className="schedule-range-controls"><button type="button" aria-label={t('policySchedule.prevMonth')} onClick={() => shiftMonth(-1)}><ChevronLeft /></button>
        <ScheduleSelect ariaLabel={t('policySchedule.monthAria')} value={String(viewMonth.getMonth())} items={months} onChange={selectMonth} />
        <ScheduleSelect ariaLabel={t('policySchedule.yearAria')} value={String(viewMonth.getFullYear())} items={years.map((year) => ({ value: String(year), label: String(year) }))} onChange={selectYear} />
        <button type="button" aria-label={t('policySchedule.nextMonth')} onClick={() => shiftMonth(1)}><ChevronRight /></button></div>
    </CardHeader>
    <CardContent>
      <div className="schedule-content-layout">
      <div className="schedule-scroll" role="region" aria-label={t('policySchedule.calendarAria', { month: monthLabel })} tabIndex={0}>
        {isLoading || showLoading ? <LoadingStatus visible={showLoading} className="calendar-loading" label={t('policySchedule.loading')} announce={announceLoading}><div className="calendar-loading-weekdays">{Array.from({ length: 7 }, (_, index) => <Skeleton key={index} />)}</div>{Array.from({ length: 5 }, (_, week) => <div className="calendar-loading-week" key={week}>{Array.from({ length: 7 }, (_, day) => <Skeleton key={day} />)}</div>)}</LoadingStatus> : <>
        <div className="calendar-month-grid">
          <div className="calendar-weekdays">{WEEKDAYS.map((weekday) => <span key={weekday}>{weekday}</span>)}</div>
          <div className="calendar-weeks">{weeks.map((week) => {
            const segments = getWeekSegments(week, scheduledPolicies)
            const trackCount = Math.max(segments.length ? Math.max(...segments.map((segment) => segment.track)) + 1 : 0, 1)
            return <div className="calendar-week" key={toDateKey(week[0])} style={{ '--schedule-tracks': trackCount } as CSSProperties}>
              {week.map((day, index) => <div className={`calendar-day ${index === 6 ? 'is-last-day' : ''} ${day.getMonth() === monthStart.getMonth() ? '' : 'is-outside'} ${toDateKey(day) === todayKey ? 'is-today' : ''}`} key={toDateKey(day)} style={{ gridColumn: index + 1, gridRow: `1 / ${trackCount + 2}` }}><span>{day.getDate()}</span></div>)}
              {segments.map(({ policy, start, end, track }) => {
                const displayName = formatPolicyDisplayName(policy.name)
                const lifecycle = getPolicyLifecycle(policy)
                const dates = formatDateRange(policy.effectiveFrom, policy.effectiveUntil, i18n.language)
                return <Tooltip key={`${policy.id}-${toDateKey(week[0])}`}>
                  <TooltipTrigger render={<button type="button" className={`schedule-bar is-${lifecycle} ${selectedPolicyId === policy.id ? 'is-selected' : ''}`} style={{ gridColumn: `${start + 1} / ${end + 1}`, gridRow: track + 2 }} aria-label={t('policySchedule.barAria', { name: displayName, status: t(SCHEDULE_STATUS_KEY[lifecycle]), dates })} onClick={() => setSelectedPolicyId(policy.id)} />}><span>{displayName}</span></TooltipTrigger>
                  <TooltipContent className="schedule-tooltip"><strong>{displayName}</strong><span>{dates}</span><span className="schedule-tooltip-status">{t(LIFECYCLE_LABEL_KEY[lifecycle])}</span></TooltipContent>
                </Tooltip>
              })}
            </div>
          })}</div>
        </div>
        {!scheduledPolicies.length && <p className="schedule-month-empty">{t('policySchedule.monthEmpty')}</p>}
        </>}
      </div>
      <aside className="schedule-detail-panel" aria-live="polite">
        {isLoading || showLoading ? <LoadingStatus visible={showLoading} className="schedule-detail-loading" label={t('policySchedule.loadingDetails')} announce={announceLoading}><Skeleton className="loading-detail-label" /><Skeleton className="loading-detail-title" /><Skeleton className="loading-detail-copy" /><Skeleton className="loading-detail-copy short" /></LoadingStatus> : selectedPolicy ? <>
          <div className="schedule-detail-topline"><span>{t('policySchedule.detailsEyebrow')}</span><button type="button" aria-label={t('policySchedule.clearSelected')} onClick={() => { (document.querySelector<HTMLElement>('.schedule-bar.is-selected') ?? document.querySelector<HTMLElement>('.schedule-scroll'))?.focus(); setSelectedPolicyId(null) }}>×</button></div>
          <h3>{formatPolicyDisplayName(selectedPolicy.name)}</h3>
          <PolicyStatusBadge policy={selectedPolicy} />
          <p className="schedule-detail-description">{selectedPolicy.description || t('policySchedule.noSummary')}</p>
          <dl className="schedule-detail-facts"><div><dt>{t('policySchedule.effective')}</dt><dd>{formatDateRange(selectedPolicy.effectiveFrom, selectedPolicy.effectiveUntil, i18n.language)}</dd></div><div><dt>{t('policySchedule.owner')}</dt><dd>{selectedPolicy.createdBy}</dd></div></dl>
          {selectedPolicy.labels.length > 0 && <div className="schedule-detail-labels">{selectedPolicy.labels.map((label) => <PolicyLabelBadge label={label} key={label} />)}</div>}
          <Button variant="outline" size="sm" className="schedule-open-policy" onClick={() => navigate(`/policies/${selectedPolicy.id}`)}>{t('policyDetail.page.openPolicy')} <ArrowUpRight data-icon="inline-end" /></Button>
        </> : <div className="schedule-detail-empty"><span>{t('policySchedule.detailsEyebrow')}</span><p>{t('policySchedule.detailsEmpty')}</p></div>}
      </aside>
      </div>
      <div className="schedule-footer"><span><i className="schedule-dot is-active" />{t('policySchedule.legend.active')}</span><span><i className="schedule-dot is-scheduled" />{t('policySchedule.legend.scheduled')}</span>{reviewEnabled && <span><i className="schedule-dot is-pending" />{t('policySchedule.legend.pending')}</span>}<span><i className="schedule-dot is-draft" />{t('policySchedule.legend.draft')}</span><span><i className="schedule-dot is-inactive" />{t('policySchedule.legend.off')}</span><Button variant="ghost" size="sm" onClick={() => { if (onViewPolicies) onViewPolicies(); else navigate('/policies') }}>{t('policySchedule.viewPolicies')}</Button></div>
    </CardContent>
  </Card>
}

function getWeekSegments(week: Date[], policies: Policy[]) {
  const weekStart = toDateKey(week[0])
  const weekEnd = toDateKey(week[6])
  const ranges = policies.flatMap((policy) => {
    const rangeStart = policy.effectiveFrom && policy.effectiveFrom > weekStart ? policy.effectiveFrom : weekStart
    const rangeEnd = policy.effectiveUntil && policy.effectiveUntil < weekEnd ? policy.effectiveUntil : weekEnd
    if (rangeStart > rangeEnd) return []
    return [{ policy, start: differenceInDays(parseDateKey(rangeStart), week[0]), end: differenceInDays(parseDateKey(rangeEnd), week[0]) + 1 }]
  }).sort((left, right) => left.start - right.start || left.end - right.end || compareNames(left.policy.name, right.policy.name))

  const trackEnds: number[] = []
  return ranges.map((range) => {
    let track = trackEnds.findIndex((end) => end <= range.start)
    if (track < 0) track = trackEnds.length
    trackEnds[track] = range.end
    return { ...range, track }
  })
}

function overlapsMonth(policy: Policy, firstDay: string, lastDay: string) {
  return (!policy.effectiveUntil || policy.effectiveUntil >= firstDay) && (!policy.effectiveFrom || policy.effectiveFrom <= lastDay)
}
function startOfDay(date: Date) { return new Date(date.getFullYear(), date.getMonth(), date.getDate()) }
function addDays(date: Date, days: number) { const next = new Date(date); next.setDate(date.getDate() + days); return next }
function parseDateKey(value: string) { const [year, month, day] = value.split('-').map(Number); return new Date(year, month - 1, day) }
function differenceInDays(left: Date, right: Date) { return Math.round((left.getTime() - right.getTime()) / 86400000) }
function formatDateRange(from: string | null, until: string | null, language?: string) {
  const lng = language ?? i18n.language
  return `${from ? formatShort(parseDateKey(from)) : i18n.t('policies:policySchedule.anyDate', { lng })} – ${until ? formatShort(parseDateKey(until)) : i18n.t('policies:policySchedule.noEnd', { lng })}`
}
function formatShort(date: Date) { return formatMonthDayYear(date) }

function ScheduleSelect({ ariaLabel, value, items, onChange }: { ariaLabel: string; value: string; items: { value: string; label: string }[]; onChange: (value: string | null) => void }) {
  const selected = items.find((item) => item.value === value)?.label ?? value
  return <Select.Root value={value} onValueChange={onChange}>
    <Select.Trigger className="schedule-select-trigger" aria-label={ariaLabel}><Select.Value>{selected}</Select.Value><Select.Icon><ChevronRight className="schedule-select-chevron" /></Select.Icon></Select.Trigger>
    <Select.Portal><Select.Positioner className="schedule-select-positioner" sideOffset={6}><Select.Popup className={`schedule-select-popup ${popupMotion}`}><Select.List>{items.map((item) => <Select.Item key={item.value} value={item.value} className="schedule-select-item"><Select.ItemText>{item.label}</Select.ItemText><Select.ItemIndicator>✓</Select.ItemIndicator></Select.Item>)}</Select.List></Select.Popup></Select.Positioner></Select.Portal>
  </Select.Root>
}
