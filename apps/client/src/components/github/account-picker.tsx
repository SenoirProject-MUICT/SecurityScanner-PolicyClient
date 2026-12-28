import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { LoaderCircle, Search } from 'lucide-react'
import { toast } from 'sonner'
import { StateView } from '@/components/state-view/state-view'
import { SearchIllustration } from '@/components/illustrations/search-illustration'
import { useOpenSettings } from '@/components/shell/open-settings'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { BRAND } from '@/constants/brand'
import { compareNames } from '@/libs/format'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { usePlatformRole } from '@/libs/platform/hooks'
import type { GithubCallbackReason } from '@/libs/repositories/callback'
import { useGithubAppVisibility, usePendingInstallations, useRepositoryConnectionActions } from '@/libs/repositories/hooks'
import { linkFailureReason } from '@/libs/repositories/link-failure'
import type { PendingInstallation } from '@/libs/repositories/types'
import { useConnectGithub } from '@/libs/repositories/use-connect-github'
import { useWorkspaces } from '@/libs/workspaces/hooks'
import { useWorkspaceStore } from '@/stores/workspace-store'
import './account-picker.css'

/** From this many accounts on, the list can be searched and scrolls. */
const SEARCHABLE = 6
const BUTTON_LOGIN_LENGTH = 28

type Props = {
  token: string
  onLinked: () => void
  onCancel: () => void
  onFailed: (reason: GithubCallbackReason) => void
}

/** One question, a list to choose from, what everyone will see, and one button that names the account. */
export function GithubAccountPicker({ token, onLinked, onCancel, onFailed }: Props) {
  const { installations, isLoading, error } = usePendingInstallations(token)
  const { linkInstallation, linkingInstallationId } = useRepositoryConnectionActions()
  const { visibility } = useGithubAppVisibility()
  const { isPlatformOwner } = usePlatformRole()
  const { startConnect } = useConnectGithub()
  const openSettings = useOpenSettings()
  const { workspaces } = useWorkspaces()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const workspaceName = workspaces.find((item) => item.id === workspaceId)?.name
  const [chosenId, setChosenId] = useState<number | null>(null)
  const [needsChoice, setNeedsChoice] = useState(false)
  const [query, setQuery] = useState('')
  const headingRef = useRef<HTMLHeadingElement>(null)
  const headingId = useId()
  const formId = useId()
  const isPhone = useIsMobile()
  const consequenceId = useId()

  // The person's own account first, then organizations by name.
  const accounts = useMemo(() => [...installations].sort((a, b) => Number(a.accountType !== 'User') - Number(b.accountType !== 'User') || compareNames(a.accountLogin, b.accountLogin)), [installations])
  const isReady = !isLoading && !error

  useEffect(() => { if (isReady) headingRef.current?.focus() }, [isReady])
  const failure = error ? linkFailureReason(error) ?? 'github_error' : null
  useEffect(() => { if (failure) onFailed(failure) }, [failure, onFailed])

  if (!isReady) return <div className="pk" aria-busy="true">
    <Skeleton className="h-6 w-3/4" aria-label="Loading GitHub accounts" />
    <Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" />
  </div>

  const isPrivate = visibility === 'private'
  const makePublic = (label: string) => <button type="button" className="pk-link" onClick={(event) => openSettings('admin-github', event.currentTarget)}>{label}</button>

  if (!accounts.length) return isPrivate
    ? <StateView kind="empty" illustration={<SearchIllustration />} headingRef={headingRef} title={`None of your GitHub accounts can use ${BRAND.name} yet`}
        description={isPlatformOwner ? `${BRAND.name}’s GitHub App is private, so only the account that owns it can install it.` : `${BRAND.name}’s GitHub App is private, so only its own account can use it. Ask the platform owner to make it public.`}
        action={isPlatformOwner ? { label: 'Make the app public', onClick: () => openSettings('admin-github') } : undefined}
        secondaryAction={{ label: 'Cancel', onClick: onCancel }} />
    : <StateView kind="empty" illustration={<SearchIllustration />} headingRef={headingRef} title="None of your GitHub accounts can be connected"
        description={`${BRAND.name} isn’t installed on an account you manage, or those accounts already belong to other workspaces. For an organization, you need to be its owner.`}
        action={{ label: `Install ${BRAND.name} on an account`, onClick: () => void startConnect({ newAccount: true }) }}
        secondaryAction={{ label: 'Cancel', onClick: onCancel }} />

  const single = accounts.length === 1
  const chosen = single ? accounts[0] : accounts.find((account) => account.installationId === chosenId)
  const linking = linkingInstallationId === null ? null : accounts.find((account) => account.installationId === linkingInstallationId) ?? chosen
  const viewer = accounts[0].viewerLogin
  const awaiting = accounts[0].awaitingPermission ?? []
  const matches = accounts.filter((account) => account.accountLogin.toLowerCase().includes(query.trim().toLowerCase()))
  const workspace = workspaceName ?? 'this workspace'

  async function connect(event: FormEvent) {
    event.preventDefault()
    if (linking) return
    if (!chosen) { setNeedsChoice(true); return }
    try {
      await linkInstallation({ token, installationId: chosen.installationId })
      onLinked()
    } catch (cause) {
      const reason = linkFailureReason(cause)
      if (reason) onFailed(reason)
      else toast.error('Could not connect GitHub', { description: cause instanceof Error ? cause.message : 'Please try again.', duration: 15000 })
    }
  }

  let other: ReactNode = <>Not here? <button type="button" className="pk-link" onClick={() => void startConnect({ newAccount: true })}>Use another GitHub account</button></>
  if (isPrivate) other = isPlatformOwner
    ? <>Other accounts can’t be added while {BRAND.name}’s GitHub App is private. {makePublic('Make it public')}</>
    : <>Other accounts can’t be added while {BRAND.name}’s GitHub App is private. Ask the platform owner to make it public.</>

  const foot = <div className={isPhone ? 'pk-foot pk-foot-dock' : 'pk-foot'}>
      <p className="pk-consequence" id={consequenceId} aria-live="polite">{chosen ? consequence(workspace, chosen) : needsChoice ? <strong>Choose an account first.</strong> : 'Choose an account to see what this workspace will show.'}</p>
      <div className="pk-actions">
        <Button type="submit" form={formId} className="pk-connect" focusableWhenDisabled disabled={Boolean(linking)} aria-disabled={linking || !chosen ? true : undefined} aria-describedby={consequenceId} aria-label={linking || !chosen ? undefined : `Connect ${chosen.accountLogin}`}>
          {linking && <LoaderCircle aria-hidden="true" className="animate-spin" data-icon="inline-start" />}
          <span className="truncate">{linking ? 'Connecting…' : chosen ? `Connect ${shorten(chosen.accountLogin)}` : 'Connect'}</span>
        </Button>
        {!linking && <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>}
      </div>
    </div>

  return <form id={formId} className={isPhone ? 'pk pk-docked' : 'pk'} aria-busy={linking ? true : undefined} onSubmit={(event) => void connect(event)}>
    <h2 className="pk-heading" id={headingId} ref={headingRef} tabIndex={-1}>{single ? `Connect ${accounts[0].accountLogin} to this workspace?` : 'Which GitHub account is this workspace for?'}</h2>
    <p className="pk-intro">{viewer
      ? <>As <span className="pk-viewer"><Avatar name={viewer} size={24} src={accounts.find((account) => account.accountLogin === viewer)?.avatarUrl} /> {viewer}</span> on GitHub, {single ? `this is the only account with ${BRAND.name} installed that you can connect.` : `you can connect these accounts, which have ${BRAND.name} installed.`}</>
      : `Your GitHub accounts that already have ${BRAND.name} installed.`}</p>
    <fieldset className="pk-field" aria-labelledby={single ? undefined : headingId}>
      {accounts.length >= SEARCHABLE && <label className="pk-find"><Search aria-hidden="true" /><input type="search" aria-label="Find an account" placeholder="Find an account" value={query} onChange={(event) => setQuery(event.target.value)} /></label>}
      <ul className={accounts.length >= SEARCHABLE ? 'pk-list pk-list-scroll' : 'pk-list'}>
        {matches.map((account) => <li key={account.installationId}>
          {single
            ? <div className="pk-row"><Account account={account} /></div>
            : <label className="pk-row">
                <input type="radio" name="github-account" checked={account.installationId === chosenId} disabled={Boolean(linking)} onChange={() => { setChosenId(account.installationId); setNeedsChoice(false) }} />
                <Account account={account} />
              </label>}
        </li>)}
      </ul>
      {!matches.length && <p className="pk-none">No account matches “{query.trim()}”.</p>}
    </fieldset>
    <p className="pk-other">{other}</p>
    {awaiting.map((login) => <p className="pk-other" key={login}>{login} can’t be connected yet: {BRAND.name} needs the Members permission there. The platform owner adds it in the GitHub App’s settings, then an owner of {login} approves it.</p>)}
    {isPhone ? createPortal(foot, document.body) : foot}
    <p className="sr-only" role="status">{linking ? `Connecting ${linking.accountLogin}` : ''}</p>
  </form>
}

function Account({ account }: { account: PendingInstallation }) {
  const type = account.accountType === 'Organization' ? 'Organization' : 'Personal account'
  const count = account.repositoryCount
  return <>
    <Avatar name={account.accountLogin} src={account.avatarUrl} shape={account.accountType === 'Organization' ? 'workspace' : 'person'} />
    <span className="pk-account"><span className="pk-name">{account.accountLogin}</span>{' '}<span className="pk-meta">{type}{typeof count === 'number' ? ` · ${count} ${count === 1 ? 'repository' : 'repositories'}` : ''}</span></span>
  </>
}

function consequence(workspace: string, account: PendingInstallation) {
  const count = account.repositoryCount
  const from = typeof count !== 'number' ? '' : count === 1 ? 'the 1 repository in ' : `the ${count} repositories in `
  return <>Everyone in {workspace} will see pull requests from {from}<strong>{account.accountLogin}</strong>.</>
}

const shorten = (login: string) => login.length > BUTTON_LOGIN_LENGTH ? `${login.slice(0, BUTTON_LOGIN_LENGTH)}…` : login
