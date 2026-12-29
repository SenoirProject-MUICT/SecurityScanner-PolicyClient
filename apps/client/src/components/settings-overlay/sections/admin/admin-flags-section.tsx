import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { ApiError, HttpStatus } from '@/libs/api/client'
import { usePlatformFlags, useSetPlatformFlag } from '@/libs/platform/hooks'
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

  const openRegistration = query.data.some((flag) => flag.key === 'openRegistration' && flag.enabled)

  return (
    <>
      {header}
      <div className="adm-flag-list">
        {query.data.map((flag) => {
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
                  aria-label={flag.name}
                  aria-describedby={error ? errorId : undefined}
                  checked={enabled}
                  disabled={isSaving || alwaysOn || savingKey !== null}
                  onCheckedChange={(checked) => handleToggle(flag, checked)}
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
    </>
  )
}
