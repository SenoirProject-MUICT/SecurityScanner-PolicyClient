import { useRef, useState } from 'react'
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

const GENERIC_SAVE_ERROR = 'Couldn’t save. Check your connection and try again.'

export default function AdminFlagsSection() {
  const query = usePlatformFlags()
  const toggle = useSetPlatformFlag()
  const [savingKey, setSavingKey] = useState<PlatformFlagKey | null>(null)
  const [errors, setErrors] = useState<Partial<Record<PlatformFlagKey, string>>>({})
  const [statusMessage, setStatusMessage] = useState('')
  const [lostAccess, setLostAccess] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState<boolean | null>(null)
  const email = usePlatformEmail(confirmOpen === true)
  const registrationSwitch = useRef<HTMLButtonElement>(null)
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
          <span className="sr-only">Loading feature flags</span>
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
          <h3>Couldn’t load feature flags</h3>
          <p>Check your connection and try again.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>
            Try again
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
          setStatusMessage(`${updated.name} is ${updated.enabled ? 'on' : 'off'} for everyone`)
        },
        onError: (cause) => {
          if (cause instanceof ApiError && cause.status === HttpStatus.Forbidden) {
            setLostAccess(true)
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
                <p className="adm-flag-effect">{alwaysOn ? 'Always on while open registration is on.' : flag.offEffect}</p>
              </div>
              <div className={`adm-flag-control${enabled ? ' is-on' : ''}${isSaving ? ' is-busy' : ''}`}>
                <span aria-hidden="true">{isSaving ? 'Saving…' : enabled ? 'On' : 'Off'}</span>
                <Switch
                  id={switchId}
                  ref={flag === registration ? registrationSwitch : undefined}
                  title={alwaysOn ? 'You can’t turn this off while Open registration is on.' : undefined}
                  aria-label={flag.name}
                  aria-describedby={error ? errorId : undefined}
                  checked={enabled}
                  disabled={isSaving || alwaysOn || savingKey !== null}
                  onCheckedChange={(checked) => {
                    if (flag === registration) setConfirmOpen(checked)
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
        Flags are defined in Zentra’s code. New ones appear here after an update.
      </p>
      <p className="sr-only" role="status" aria-live="polite">
        {statusMessage}
      </p>
      <RecentChanges area="flags" />
      <AlertDialog open={confirmOpen !== null} onOpenChange={(open) => { if (!open) setConfirmOpen(null) }}>
        <AlertDialogContent initialFocus={cancel} finalFocus={registrationSwitch}>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmOpen ? 'Open registration to anyone?' : 'Only allow people with an invitation?'}</AlertDialogTitle>
            <AlertDialogDescription>{confirmOpen
              ? 'Anyone who can open this Zentra can create an account and their own workspace. They can’t see your workspaces until someone invites them or gives them a join code.'
              : `New people will need an invite link or a join code.${workspaceCreation?.enabled ? '' : ' Only you can create workspaces.'} Everyone who already has an account keeps it.`}</AlertDialogDescription>
          </AlertDialogHeader>
          {confirmOpen && email.data?.emailLinkState === 'off' && <p className="adm-flag-effect">
            Email isn’t connected, so Zentra can’t check addresses. <Link to={{ pathname: location.pathname, search: emailParams.toString() }}>Connect email</Link>
          </p>}
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancel}>Cancel</AlertDialogCancel>
            <AlertDialogAction variant={confirmOpen ? 'default' : 'destructive'} onClick={() => {
              if (registration && confirmOpen !== null) handleToggle(registration, confirmOpen)
              setConfirmOpen(null)
            }}>{confirmOpen ? 'Turn on' : 'Turn off open registration'}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
