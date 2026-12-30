import { ButtonSpinner } from '@/components/ui/button-spinner'
import { useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Check, Monitor, Smartphone, X } from 'lucide-react'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { SettingsSection } from '@/components/settings/settings-section'
import { formatMonthDayAutoYear } from '@/libs/format'
import { useDevices, useForgetDevices, useSignOutDevice, useSignOutOtherDevices } from '@/libs/auth/devices'
import type { Device } from '@/libs/auth/types'
import '@/components/settings/settings-button.css'
import './devices-section.css'

/** What the line above the list says, if anything. */
export type DevicesNotice = { kind: 'password' } | { kind: 'signed-out'; text: string } | null

const DANGER_BUTTON = 'settings-button settings-button-secondary settings-button-danger settings-button-sm'

type DevicesSectionProps = {
  userId: string
  notice: DevicesNotice
  onNotice: (notice: DevicesNotice) => void
  signingOutHere: boolean
  onSignOutHere: () => void
}

export function DevicesSection({ userId, notice, onNotice, signingOutHere, onSignOutHere }: DevicesSectionProps) {
  const { t } = useTranslation('settings')
  const { data, isPending, isFetching, hasNextPage, fetchNextPage, isFetchingNextPage, isFetchNextPageError, refetch } = useDevices(userId)
  const forget = useForgetDevices(userId)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [asking, setAsking] = useState(false)
  const devices = data?.pages.flatMap((page) => page.items)
  const others = devices?.filter((device) => !device.isCurrent).length ?? 0
  const onlyHere = Boolean(devices) && others === 0 && !hasNextPage

  // After a password change, say the others are signed out only once the list shows it.
  const message = notice?.kind === 'signed-out' ? notice.text
    : notice?.kind === 'password' && onlyHere && !isFetching ? t('accountSettings.devicesNoticePassword')
      : ''

  return <div id="settings-row-devices" className="devices">
    <SettingsSection id="account-devices" headingLevel="h3" headingRef={headingRef} headingTabIndex={-1} title={t('accountSettings.devicesTitle')} description={t('accountSettings.devicesDescription')}>
      <p role="status" className="devices-notice">{message && <><Check aria-hidden="true" />{message}</>}</p>
      {devices ? <>
        <ul className="devices-list">
          {devices.map((device) => <DeviceRow
            key={device.id}
            device={device}
            signingOutHere={signingOutHere}
            onSignOutHere={onSignOutHere}
            headingRef={headingRef}
            forget={async () => {
              await forget((other) => other.id !== device.id)
              onNotice({ kind: 'signed-out', text: t('accountSettings.devicesNoticeSignedOut', { device: device.deviceLabel }) })
            }}
          />)}
        </ul>
        {isFetchNextPageError && <p role="alert" className="devices-error devices-more-error">{t('accountSettings.devicesLoadMoreFailed')}</p>}
        {hasNextPage && <Button type="button" variant="ghost" size="sm" className="settings-button settings-button-ghost devices-more" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>{isFetchingNextPage ? t('accountSettings.devicesLoadingMore') : t('accountSettings.devicesShowMore')}</Button>}
        {onlyHere
          ? <p className="devices-only">{t('accountSettings.devicesOnlyHere')}</p>
          : <Button type="button" variant="outline" size="sm" className={`${DANGER_BUTTON} devices-others`} onClick={() => setAsking(true)}>{t('accountSettings.devicesSignOutAll')}</Button>}
      </> : isPending ? <div role="status" aria-label={t('accountSettings.devicesLoading')}>
        {[0, 1, 2].map((row) => <div key={row} className="devices-row">
          <Skeleton className="settings-skeleton devices-skeleton-icon" />
          <div className="devices-text"><Skeleton className="settings-skeleton devices-skeleton-name" /><Skeleton className="settings-skeleton devices-skeleton-meta" /></div>
        </div>)}
      </div> : <div role="alert" className="devices-failed">
        <h4>{t('accountSettings.devicesLoadFailedTitle')}</h4>
        <p>{t('accountSettings.devicesLoadFailedBody')}</p>
        <div className="devices-failed-actions">
          <Button type="button" variant="outline" size="sm" className="settings-button settings-button-secondary settings-button-sm" disabled={isFetching} onClick={() => void refetch()}>{t('accountSettings.devicesTryAgain')}</Button>
          <Button type="button" variant="outline" size="sm" className={DANGER_BUTTON} disabled={signingOutHere} onClick={onSignOutHere}>{t('accountSettings.devicesSignOutHere')}</Button>
        </div>
      </div>}
    </SettingsSection>
    <SignOutOthersDialog
      open={asking}
      onOpenChange={setAsking}
      count={hasNextPage ? null : others}
      onDone={async () => {
        await forget((device) => device.isCurrent)
        setAsking(false)
        onNotice({ kind: 'signed-out', text: t('accountSettings.devicesOthersSignedOut') })
        headingRef.current?.focus()
      }}
    />
  </div>
}

type DeviceRowProps = {
  device: Device
  signingOutHere: boolean
  onSignOutHere: () => void
  headingRef: RefObject<HTMLHeadingElement | null>
  forget: () => Promise<void>
}

function DeviceRow({ device, signingOutHere, onSignOutHere, headingRef, forget }: DeviceRowProps) {
  const { t } = useTranslation('settings')
  const { mutateAsync, isPending, isError } = useSignOutDevice()
  const row = useRef<HTMLLIElement>(null)
  const busy = device.isCurrent ? signingOutHere : isPending
  const Icon = /iphone|android/i.test(device.deviceLabel) ? Smartphone : Monitor

  async function signOut() {
    if (busy) return
    if (device.isCurrent) return onSignOutHere()
    try { await mutateAsync(device.id) } catch { return }
    // Move on while this row is still here, unless the person has moved elsewhere.
    if (row.current?.contains(document.activeElement) || document.activeElement === document.body) {
      (row.current?.nextElementSibling?.querySelector('button') ?? headingRef.current)?.focus()
    }
    await forget()
  }

  return <li ref={row} className="devices-row">
    <Icon className="devices-icon" aria-hidden="true" />
    <div className="devices-text">
      <p className="devices-name"><span>{device.deviceLabel}</span>{device.isCurrent && <span className="devices-here">{t('accountSettings.devicesThisDevice')}</span>}</p>
      <p className="devices-meta">{activity(device, t)} · {t('accountSettings.devicesSignedIn')} <time dateTime={device.createdAt}>{formatMonthDayAutoYear(device.createdAt)}</time></p>
      {isError && <p role="alert" className="devices-error">{t('accountSettings.devicesSignOutFailed')}</p>}
    </div>
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={DANGER_BUTTON}
      aria-label={device.isCurrent ? undefined : t('accountSettings.devicesSignOutDevice', { device: device.deviceLabel })}
      aria-disabled={busy || undefined}
      onClick={() => void signOut()}
    >
      <ButtonSpinner active={busy} />{busy ? t('accountSettings.devicesSigningOut') : t('accountSettings.devicesSignOut')}
    </Button>
  </li>
}

function SignOutOthersDialog({ open, onOpenChange, count, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; count: number | null; onDone: () => Promise<void> }) {
  const { t } = useTranslation('settings')
  const { mutateAsync, isPending, isError, reset } = useSignOutOtherDevices()

  async function confirm() {
    try { await mutateAsync() } catch { return }
    await onDone()
  }

  const body = count === null
    ? t('accountSettings.devicesSignOutBodyUnknown')
    : count === 1
      ? t('accountSettings.devicesSignOutBodyOne')
      : t('accountSettings.devicesSignOutBodyMany', { count })
  const action = count === null
    ? t('accountSettings.devicesSignOutActionUnknown')
    : count === 1
      ? t('accountSettings.devicesSignOutActionOne', { count })
      : t('accountSettings.devicesSignOutActionMany', { count })

  return <AlertDialog open={open} onOpenChange={(next) => { if (isPending) return; if (next) reset(); onOpenChange(next) }} onOpenChangeComplete={(next) => { if (!next) reset() }}>
    <AlertDialogContent className="devices-confirm">
      <span className="devices-confirm-handle" aria-hidden="true" data-sheet-grab="" />
      <AlertDialogCancel variant="ghost" size="icon-sm" className="devices-confirm-close" aria-label={t('accountSettings.devicesClose')} disabled={isPending}><X aria-hidden="true" /></AlertDialogCancel>
      <AlertDialogHeader className="devices-confirm-header">
        <AlertDialogTitle>{t('accountSettings.devicesSignOutAllTitle')}</AlertDialogTitle>
        <AlertDialogDescription>{body}</AlertDialogDescription>
      </AlertDialogHeader>
      {isError && <p role="alert" className="devices-error">{t('accountSettings.devicesSignOutAllFailed')}</p>}
      <AlertDialogFooter>
        <AlertDialogCancel variant="ghost" className="max-sm:h-11" disabled={isPending}>{t('accountSettings.devicesCancel')}</AlertDialogCancel>
        <Button type="button" focusableWhenDisabled disabled={isPending} className="border-(--danger-strong) bg-(--danger-strong) text-(--danger-confirm-text) hover:border-(--danger-hover) hover:bg-(--danger-hover) focus-visible:ring-(--danger-strong)/25 aria-disabled:opacity-50 max-sm:h-11" onClick={() => void confirm()}>{isPending ? t('accountSettings.devicesSigningOut') : action}</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

const FIVE_MINUTES = 5 * 60_000

/** The server keeps activity to about five minutes, so anything newer is "now". */
function activity({ isCurrent, lastActiveAt }: Device, t: TFunction<'settings'>) {
  const age = Date.now() - new Date(lastActiveAt).getTime()
  if (isCurrent || age < FIVE_MINUTES) return t('accountSettings.devicesActivityActiveNow')
  const minutes = Math.floor(age / 60_000)
  if (minutes < 60) return t(minutes === 1 ? 'accountSettings.devicesActivityMinutesOne' : 'accountSettings.devicesActivityMinutesMany', { count: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t(hours === 1 ? 'accountSettings.devicesActivityHoursOne' : 'accountSettings.devicesActivityHoursMany', { count: hours })
  return t('accountSettings.devicesActivityDate', { date: formatMonthDayAutoYear(lastActiveAt) })
}
