import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useLocation } from 'react-router'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { ApiError, HttpStatus } from '@/libs/api/client'
import { usePlatformEmail, usePlatformFlags, useSetPlatformFlag } from '@/libs/platform/hooks'
import type { PlatformFlagKey, PlatformFlag } from '@/libs/platform/types'
import { SectionHeader } from '../../section-header'
import { sectionById } from '../../sections'
import { AdminLostAccess } from './admin-lost-access'
import { RecentChanges } from './recent-changes'
import './admin.css'

export default function AdminFlagsSection() {
  const { t } = useTranslation('settings')
  const GENERIC_SAVE_ERROR = t('admin.flags.genericError')
  const query = usePlatformFlags()
  const toggle = useSetPlatformFlag()
  const [savingKey, setSavingKey] = useState<PlatformFlagKey | null>(null)
  const [errors, setErrors] = useState<Partial<Record<PlatformFlagKey, string>>>({})
  const [statusMessage, setStatusMessage] = useState('')
  const [lostAccess, setLostAccess] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState<boolean | null>(null)
  const [confirmCloseTwoStep, setConfirmCloseTwoStep] = useState(false)
  const email = usePlatformEmail(confirmOpen === true)
  const registrationSwitch = useRef<HTMLButtonElement>(null)
  const twoStepSwitch = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const location = useLocation()
  const emailParams = new URLSearchParams(location.search)
  emailParams.set('settings', 'admin-email')

  const header = <SectionHeader section={sectionById('admin-flags')} />

  if (lostAccess || (query.error instanceof ApiError && query.error.status === HttpStatus.Forbidden)) {
    return (
      <>
        {header}
        <AdminLostAccess />
      </>
    )
  }

  if (query.isPending) {
    return (
      <>
        {header}
        <div className="adm-skeleton" aria-busy="true">
          <span className="sr-only">{t('admin.flags.loading')}</span>
          <i /><i /><i />
        </div>
      </>
    )
  }

  if (query.isError || !query.data) {
    return (
      <>
        {header}
        <div className="so-plain" role="alert">
          <h3>{t('admin.flags.loadErrorTitle')}</h3>
          <p>{t('admin.flags.loadErrorBody')}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>
            {t('admin.flags.tryAgain')}
          </Button>
        </div>
      </>
    )
  }

  function handleToggle(flag: PlatformFlag, nextEnabled: boolean) {
    if (savingKey === flag.key) return
    setSavingKey(flag.key)
    setErrors((current) => {
      if (!current[flag.key]) return current
      const next = { ...current }
      delete next[flag.key]
      return next
    })
    toggle.mutate(
      { key: flag.key, enabled: nextEnabled },
      {
        onSuccess: (updated) => {
          setStatusMessage(t(updated.enabled ? 'admin.flags.statusOn' : 'admin.flags.statusOff', { name: updated.name }))
        },
        onError: (cause) => {
          if (cause instanceof ApiError && cause.status === HttpStatus.Forbidden) {
            setLostAccess(true)
            return
          }
          if (cause instanceof ApiError && cause.code === 'workspace_requirements_active') {
            setErrors((current) => ({ ...current, [flag.key]: t('admin.flags.twoStepBlockedByWorkspace') }))
            return
          }
          setErrors((current) => ({ ...current, [flag.key]: GENERIC_SAVE_ERROR }))
        },
        onSettled: () => {
          setSavingKey((current) => (current === flag.key ? null : current))
        },
      },
    )
  }

  const registration = query.data.find((flag) => flag.key === 'openRegistration')
  const workspaceCreation = query.data.find((flag) => flag.key === 'allowWorkspaceCreationWhenClosed')
  const twoStepFlag = query.data.find((flag) => flag.key === 'twoStepSignIn')
  const flags = [registration, workspaceCreation, ...query.data.filter((flag) => flag !== registration && flag !== workspaceCreation)]
    .filter((flag) => flag !== undefined)
  const openRegistration = registration?.enabled === true

  return (
    <>
      {header}
      <div className="adm-flag-list">
        {flags.map((flag) => {
          const alwaysOn = flag.key === 'allowWorkspaceCreationWhenClosed' && openRegistration
          const enabled = alwaysOn || flag.enabled
          const isSaving = savingKey === flag.key
          const error = errors[flag.key]
          const switchId = `adm-flag-${flag.key}`
          const errorId = `${switchId}-error`
          return (
            <div key={flag.key} className="adm-flag-row" data-flag-row={flag.key}>
              <div>
                <label htmlFor={switchId} className="adm-flag-name">{flag.name}</label>
                <p className="adm-flag-desc">{flag.description}</p>
                <p className="adm-flag-effect">{alwaysOn ? t('admin.flags.alwaysOn') : flag.offEffect}</p>
              </div>
              <div className={`adm-flag-control${enabled ? ' is-on' : ''}${isSaving ? ' is-busy' : ''}`}>
                <span aria-hidden="true">{isSaving ? t('admin.flags.saving') : enabled ? t('admin.flags.on') : t('admin.flags.off')}</span>
                <Switch
                  id={switchId}
                  ref={flag === registration ? registrationSwitch : flag === twoStepFlag ? twoStepSwitch : undefined}
                  title={alwaysOn ? t('admin.flags.cannotTurnOff') : undefined}
                  aria-label={flag.name}
                  aria-describedby={error ? errorId : undefined}
                  checked={enabled}
                  disabled={isSaving || alwaysOn || savingKey !== null}
                  onCheckedChange={(checked) => {
                    if (flag === registration) setConfirmOpen(checked)
                    else if (flag === twoStepFlag && !checked) setConfirmCloseTwoStep(true)
                    else handleToggle(flag, checked)
                  }}
                />
              </div>
              {error && (
                <p id={errorId} className="adm-flag-error" role="alert">
                  {error}
                </p>
              )}
            </div>
          )
        })}
      </div>
      <p className="adm-flag-footnote">
        {t('admin.flags.footnote')}
      </p>
      <p className="sr-only" role="status" aria-live="polite">
        {statusMessage}
      </p>
      <RecentChanges area="flags" />
      <AlertDialog open={confirmOpen !== null} onOpenChange={(open) => { if (!open) setConfirmOpen(null) }}>
        <AlertDialogContent initialFocus={cancel} finalFocus={registrationSwitch}>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmOpen ? t('admin.flags.openTitle') : t('admin.flags.closeTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{confirmOpen
              ? t('admin.flags.openBody')
              : `${t('admin.flags.closeBody')}${workspaceCreation?.enabled ? '' : t('admin.flags.closeOnlyYou')}${t('admin.flags.closeKeeps')}`}</AlertDialogDescription>
          </AlertDialogHeader>
          {confirmOpen && email.data?.emailLinkState === 'off' && <p className="adm-flag-effect">
            {t('admin.flags.emailNotice')} <Link to={{ pathname: location.pathname, search: emailParams.toString() }}>{t('admin.flags.connectEmail')}</Link>
          </p>}
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancel}>{t('admin.flags.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant={confirmOpen ? 'default' : 'destructive'} onClick={() => {
              if (registration && confirmOpen !== null) handleToggle(registration, confirmOpen)
              setConfirmOpen(null)
            }}>{confirmOpen ? t('admin.flags.turnOn') : t('admin.flags.turnOffOpen')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirmCloseTwoStep} onOpenChange={(open) => { if (!open) setConfirmCloseTwoStep(false) }}>
        <AlertDialogContent finalFocus={twoStepSwitch}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('admin.flags.closeTwoStepTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('admin.flags.closeTwoStepBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('admin.flags.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => {
              if (twoStepFlag) handleToggle(twoStepFlag, false)
              setConfirmCloseTwoStep(false)
            }}>{t('admin.flags.closeTwoStepAction')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
