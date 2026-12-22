import { useEffect, useRef, useState } from 'react'
import { Check, LoaderCircle } from 'lucide-react'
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
      setFieldError(invalid)
      if (invalid) return
    }
    setReturned(null)
    try {
      const outcome = await start.mutateAsync(underOrganization ? { target: 'organization', organization: organization.trim() } : { target: 'personal' })
      if (outcome.kind === 'form') { setLeaving(true); postManifestToGithub(outcome.postUrl, outcome.manifest) }
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 403) return onGone()
      setProblem("GitHub setup couldn't start. Try again.")
    }
  }

  if (view === 'connected') {
    return <>
      <header className="setup-head"><h1 ref={heading} tabIndex={-1}>GitHub is connected</h1><p>Workspaces can now link their repositories.</p></header>
      <div className="setup-stack">
        <div className="setup-status">
          <span><strong>{source === 'server_settings' ? 'Connected through server settings' : 'GitHub App'}</strong><span>{source === 'server_settings' ? "This server's environment provides the GitHub App. Change it there." : 'Created for this install'}</span></span>
          <span className="setup-badge"><Check aria-hidden="true" />Connected</span>
        </div>
        <Button type="button" className="setup-btn primary block" onClick={onContinue}>Continue</Button>
      </div>
    </>
  }

  if (view === 'checking') {
    return <>
      <header className="setup-head"><h1 ref={heading} tabIndex={-1}>{cameBack ? 'Finishing the connection…' : 'Connect GitHub'}</h1></header>
      <p role="status" className="sr-only">Checking GitHub…</p>
      <div className="setup-stack" aria-hidden="true"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-11 w-full" /></div>
    </>
  }

  if (view === 'unconfirmed') {
    return <>
      <header className="setup-head"><h1 ref={heading} tabIndex={-1}>Finishing the connection…</h1><p>GitHub said the app was created, but it isn&apos;t showing here yet.</p></header>
      <div className="setup-actions">
        <Button type="button" className="setup-btn primary" aria-busy={status.isFetching || undefined} aria-disabled={status.isFetching || undefined} onClick={() => void status.refetch()}>{status.isFetching ? 'Checking…' : 'Check again'}</Button>
        <Button type="button" variant="outline" className="setup-btn" onClick={onSkip}>Skip for now</Button>
      </div>
    </>
  }

  if (view === 'returned') {
    return <>
      <header className="setup-head"><h1 ref={heading} tabIndex={-1}>GitHub didn&apos;t create the app</h1><p>{returned === 'cancelled' ? 'You cancelled on GitHub. Nothing was changed.' : returned === 'expired' ? 'The GitHub page was open too long. Nothing was changed.' : 'Try again in a moment.'}</p></header>
      <div className="setup-actions">
        <Button type="button" className="setup-btn primary" onClick={() => setReturned(null)}>Try again</Button>
        <Button type="button" variant="outline" className="setup-btn" onClick={onSkip}>Skip for now</Button>
      </div>
    </>
  }

  const failed = Boolean(problem)
  return <>
    <header className="setup-head"><h1 ref={heading} tabIndex={-1}>Connect GitHub</h1><p>Zentra reviews pull requests through a GitHub App made for this install. GitHub takes about a minute.</p></header>
    <form className="setup-stack" noValidate onSubmit={(event) => { event.preventDefault(); void connect() }}>
      {status.isError && <p className="setup-hint">Couldn&apos;t check GitHub. You can still connect it.</p>}
      {problem && <p className="setup-message solo setup-tone-danger" role="alert">{problem}</p>}
      <p className="setup-bare-text">This only registers the app. Each workspace owner picks their own account and repositories.</p>
      <div className="setup-field">
        <button type="button" className="setup-link justify-self-start" aria-expanded={underOrganization} onClick={() => { setUnderOrganization((open) => !open); setFieldError(null) }}>
          {underOrganization ? 'Register it under my own account instead' : 'Register it under an organization instead'}
        </button>
        {underOrganization && <>
          <label htmlFor="setup-github-org">Organization name</label>
          <Input id="setup-github-org" autoFocus className="setup-input" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="acme-security" value={organization} aria-invalid={fieldError ? true : undefined} aria-describedby={fieldError ? 'setup-github-org-error' : undefined} onChange={(event) => { setOrganization(event.target.value); setFieldError(null) }} />
          {fieldError && <p id="setup-github-org-error" className="setup-err">{fieldError}</p>}
        </>}
      </div>
      <p className="setup-hint">You can connect GitHub later. Zentra works without it; pull request reviews start once it&apos;s connected.</p>
      <div className="setup-actions">
        <Button type="submit" className="setup-btn primary" aria-busy={start.isPending || leaving || undefined} aria-disabled={start.isPending || leaving || undefined}>
          {start.isPending || leaving ? <><LoaderCircle className="setup-spin" aria-hidden="true" />Opening GitHub…</> : failed ? 'Try again' : 'Continue to GitHub'}
        </Button>
        <Button type="button" variant="outline" className="setup-btn" onClick={onSkip}>Skip for now</Button>
      </div>
    </form>
  </>
}
