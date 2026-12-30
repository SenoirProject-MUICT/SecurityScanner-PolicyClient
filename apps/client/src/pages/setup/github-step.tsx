import { ButtonSpinner } from '@/components/ui/button-spinner'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { ApiError } from '@/libs/api/client'
import { organizationError } from '@/libs/repositories/github-login'
import { postManifestToGithub } from '@/libs/repositories/github-manifest'
import { useGithubSetupStatus, useStartPlatformGithub } from '@/libs/setup/hooks'
import type { GithubSource } from '@/libs/setup'

/** What GitHub told us when it sent the owner back to /setup/github?result=… */
export type GithubResult = 'connected' | 'already_connected' | 'cancelled' | 'github_error' | 'expired'

export function GithubStep({ result, onContinue, onSkip, onGone }: { result: GithubResult | null; onContinue: () => void; onSkip: () => void; onGone: () => void }) {
  const { t } = useTranslation()
  const status = useGithubSetupStatus()
  const start = useStartPlatformGithub()
  const heading = useRef<HTMLHeadingElement>(null)
  const [underOrganization, setUnderOrganization] = useState(false)
  const [organization, setOrganization] = useState('')
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [returned, setReturned] = useState<GithubResult | null>(result === 'cancelled' || result === 'github_error' || result === 'expired' ? result : null)
  const source: GithubSource = start.data && start.data.kind !== 'form' ? start.data.source : status.data?.configured ? status.data.source : null
  const connected = Boolean(status.data?.configured) || (start.data !== undefined && start.data.kind !== 'form')
  // GitHub just sent the owner back saying it worked: until the server agrees, this is neither done nor failed.
  // Kept from the first render: the wizard rewrites the address to /setup at once, which drops ?result.
  const [cameBack] = useState(() => result === 'connected' || result === 'already_connected')
  const view = connected ? 'connected' : returned ? 'returned' : status.isPending ? 'checking' : cameBack && !start.data ? 'unconfirmed' : 'form'

  useEffect(() => { heading.current?.focus() }, [view])

  async function connect() {
    if (start.isPending || leaving) return
    setProblem(null)
    if (underOrganization) {
      const invalid = organizationError(organization)
      setFieldError(invalid ? t(organization.trim() ? 'setup.github.orgInvalid' : 'setup.github.orgRequired') : null)
      if (invalid) return
    }
    setReturned(null)
    try {
      const outcome = await start.mutateAsync(underOrganization ? { target: 'organization', organization: organization.trim() } : { target: 'personal' })
      if (outcome.kind === 'form') { setLeaving(true); postManifestToGithub(outcome.postUrl, outcome.manifest) }
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 403) return onGone()
      setProblem(t('setup.github.startError'))
    }
  }

  if (view === 'connected') {
    return <>
      <header className="setup-head"><h1 ref={heading} tabIndex={-1}>{t('setup.github.connectedTitle')}</h1><p>{t('setup.github.connectedLede')}</p></header>
      <div className="setup-stack">
        <div className="setup-status">
          <span><strong>{source === 'server_settings' ? t('setup.github.serverSettings') : t('setup.github.appName')}</strong><span>{source === 'server_settings' ? t('setup.github.serverEnv') : t('setup.github.installApp')}</span></span>
          <span className="setup-badge"><Check aria-hidden="true" />{t('setup.github.connectedBadge')}</span>
        </div>
        <Button type="button" className="setup-btn primary block" onClick={onContinue}>{t('setup.code.continue')}</Button>
      </div>
    </>
  }

  if (view === 'checking') {
    return <>
      <header className="setup-head"><h1 ref={heading} tabIndex={-1}>{cameBack ? t('setup.github.finishing') : t('setup.github.connectTitle')}</h1></header>
      <p role="status" className="sr-only">{t('setup.github.checkingGithub')}</p>
      <div className="setup-stack" aria-hidden="true"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-11 w-full" /></div>
    </>
  }

  if (view === 'unconfirmed') {
    return <>
      <header className="setup-head"><h1 ref={heading} tabIndex={-1}>{t('setup.github.finishing')}</h1><p>{t('setup.github.unconfirmedLede')}</p></header>
      <div className="setup-actions">
        <Button type="button" className="setup-btn primary" aria-busy={status.isFetching || undefined} aria-disabled={status.isFetching || undefined} onClick={() => void status.refetch()}>{status.isFetching ? t('setup.github.checking') : t('setup.github.checkAgain')}</Button>
        <Button type="button" variant="outline" className="setup-btn" onClick={onSkip}>{t('setup.github.skip')}</Button>
      </div>
    </>
  }

  if (view === 'returned') {
    return <>
      <header className="setup-head"><h1 ref={heading} tabIndex={-1}>{t('setup.github.failedTitle')}</h1><p>{returned === 'cancelled' ? t('setup.github.cancelled') : returned === 'expired' ? t('setup.github.expired') : t('setup.github.tryLater')}</p></header>
      <div className="setup-actions">
        <Button type="button" className="setup-btn primary" onClick={() => setReturned(null)}>{t('setup.github.tryAgain')}</Button>
        <Button type="button" variant="outline" className="setup-btn" onClick={onSkip}>{t('setup.github.skip')}</Button>
      </div>
    </>
  }

  const failed = Boolean(problem)
  return <>
    <header className="setup-head"><h1 ref={heading} tabIndex={-1}>{t('setup.github.connectTitle')}</h1><p>{t('setup.github.lede')}</p></header>
    <form className="setup-stack" noValidate onSubmit={(event) => { event.preventDefault(); void connect() }}>
      {status.isError && <p className="setup-hint">{t('setup.github.cantCheck')}</p>}
      {problem && <p className="setup-message solo setup-tone-danger" role="alert">{problem}</p>}
      <p className="setup-bare-text">{t('setup.github.registersOnly')}</p>
      <div className="setup-field">
        <button type="button" className="setup-link justify-self-start" aria-expanded={underOrganization} onClick={() => { setUnderOrganization((open) => !open); setFieldError(null) }}>
          {underOrganization ? t('setup.github.registerPersonal') : t('setup.github.registerOrg')}
        </button>
        {underOrganization && <>
          <label htmlFor="setup-github-org">{t('setup.github.orgLabel')}</label>
          <Input id="setup-github-org" autoFocus className="setup-input" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="acme-security" value={organization} aria-invalid={fieldError ? true : undefined} aria-describedby={fieldError ? 'setup-github-org-error' : undefined} onChange={(event) => { setOrganization(event.target.value); setFieldError(null) }} />
          {fieldError && <p id="setup-github-org-error" className="setup-err">{fieldError}</p>}
        </>}
      </div>
      <p className="setup-hint">{t('setup.github.laterHint')}</p>
      <div className="setup-actions">
        <Button type="submit" className="setup-btn primary" aria-busy={start.isPending || leaving || undefined} aria-disabled={start.isPending || leaving || undefined}>
          <ButtonSpinner active={start.isPending || leaving} />{start.isPending || leaving ? t('setup.github.opening') : failed ? t('setup.github.tryAgain') : t('setup.github.toGithub')}
        </Button>
        <Button type="button" variant="outline" className="setup-btn" onClick={onSkip}>{t('setup.github.skip')}</Button>
      </div>
    </form>
  </>
}
