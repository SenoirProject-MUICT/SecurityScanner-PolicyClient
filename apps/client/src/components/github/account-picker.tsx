import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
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
  const { t } = useTranslation('reviews')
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
    <Skeleton className="h-6 w-3/4" aria-label={t('github.accountPicker.loading')} />
    <Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" />
  </div>

  const isPrivate = visibility === 'private'
  const makePublic = (label: string) => <button type="button" className="pk-link" onClick={(event) => openSettings('admin-github', event.currentTarget)}>{label}</button>

  if (!accounts.length) return isPrivate
    ? <StateView kind="empty" illustration={<SearchIllustration />} headingRef={headingRef} title={t('github.accountPicker.privateNoneTitle', { brand: BRAND.name })}
        description={isPlatformOwner ? t('github.accountPicker.privateOwnerBody', { brand: BRAND.name }) : t('github.accountPicker.privateOtherBody', { brand: BRAND.name })}
        action={isPlatformOwner ? { label: t('github.accountPicker.makePublic'), onClick: () => openSettings('admin-github') } : undefined}
        secondaryAction={{ label: t('securityReviews.common.cancel'), onClick: onCancel }} />
    : <StateView kind="empty" illustration={<SearchIllustration />} headingRef={headingRef} title={t('github.accountPicker.noneTitle')}
        description={t('github.accountPicker.noneBody', { brand: BRAND.name })}
        action={{ label: t('github.accountPicker.installOnAccount', { brand: BRAND.name }), onClick: () => void startConnect({ newAccount: true }) }}
        secondaryAction={{ label: t('securityReviews.common.cancel'), onClick: onCancel }} />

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
      else toast.error(t('github.connectFailed'), { description: cause instanceof Error ? cause.message : t('repositories.tryAgainPlease'), duration: 15000 })
    }
  }

  let other: ReactNode = <>{t('github.accountPicker.notHere')} <button type="button" className="pk-link" onClick={() => void startConnect({ newAccount: true })}>{t('github.accountPicker.useAnother')}</button></>
  if (isPrivate) other = isPlatformOwner
    ? <>{t('github.accountPicker.privateLimit', { brand: BRAND.name })} {makePublic(t('github.connectState.makePublic'))}</>
    : <>{t('github.accountPicker.privateLimit', { brand: BRAND.name })} {t('github.accountPicker.privateAskOwner')}</>

  const foot = <div className={isPhone ? 'pk-foot pk-foot-dock' : 'pk-foot'}>
      <p className="pk-consequence" id={consequenceId} aria-live="polite">{chosen ? consequence(workspace, chosen, t) : needsChoice ? <strong>{t('github.accountPicker.chooseFirst')}</strong> : t('github.accountPicker.choosePrompt')}</p>
      <div className="pk-actions">
        <Button type="submit" form={formId} className="pk-connect" focusableWhenDisabled disabled={Boolean(linking)} aria-disabled={linking || !chosen ? true : undefined} aria-describedby={consequenceId} aria-label={linking || !chosen ? undefined : t('github.accountPicker.connectAccount', { account: chosen.accountLogin })}>
          {linking && <LoaderCircle aria-hidden="true" className="animate-spin" data-icon="inline-start" />}
          <span className="truncate">{linking ? t('github.accountPicker.connecting') : chosen ? t('github.accountPicker.connectAccount', { account: shorten(chosen.accountLogin) }) : t('github.accountPicker.connect')}</span>
        </Button>
        {!linking && <Button type="button" variant="ghost" onClick={onCancel}>{t('securityReviews.common.cancel')}</Button>}
      </div>
    </div>

  return <form id={formId} className={isPhone ? 'pk pk-docked' : 'pk'} aria-busy={linking ? true : undefined} onSubmit={(event) => void connect(event)}>
    <h2 className="pk-heading" id={headingId} ref={headingRef} tabIndex={-1}>{single ? t('github.accountPicker.headingOne', { account: accounts[0].accountLogin }) : t('github.accountPicker.headingMany')}</h2>
    <p className="pk-intro">{viewer
      ? <>{t('github.accountPicker.asBefore')} <span className="pk-viewer"><Avatar name={viewer} size={24} src={accounts.find((account) => account.accountLogin === viewer)?.avatarUrl} /> {viewer}</span> {t('github.accountPicker.asAfter')} {single ? t('github.accountPicker.onlyOne', { brand: BRAND.name }) : t('github.accountPicker.canConnect', { brand: BRAND.name })}</>
      : t('github.accountPicker.yours', { brand: BRAND.name })}</p>
    <fieldset className="pk-field" aria-labelledby={single ? undefined : headingId}>
      {accounts.length >= SEARCHABLE && <label className="pk-find"><Search aria-hidden="true" /><input type="search" aria-label={t('github.accountPicker.find')} placeholder={t('github.accountPicker.find')} value={query} onChange={(event) => setQuery(event.target.value)} /></label>}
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
      {!matches.length && <p className="pk-none">{t('github.accountPicker.noMatch', { query: query.trim() })}</p>}
    </fieldset>
    <p className="pk-other">{other}</p>
    {awaiting.map((login) => <p className="pk-other" key={login}>{t('github.accountPicker.awaiting', { login, brand: BRAND.name })}</p>)}
    {isPhone ? createPortal(foot, document.body) : foot}
    <p className="sr-only" role="status">{linking ? t('github.accountPicker.connectingAccount', { account: linking.accountLogin }) : ''}</p>
  </form>
}

function Account({ account }: { account: PendingInstallation }) {
  const { t } = useTranslation('reviews')
  const type = account.accountType === 'Organization' ? t('github.organization') : t('github.personalAccount')
  const count = account.repositoryCount
  return <>
    <Avatar name={account.accountLogin} src={account.avatarUrl} shape={account.accountType === 'Organization' ? 'workspace' : 'person'} />
    <span className="pk-account"><span className="pk-name">{account.accountLogin}</span>{' '}<span className="pk-meta">{type}{typeof count === 'number' ? ` · ${t(count === 1 ? 'repositories.connections.repoOne' : 'repositories.connections.repoOther', { count })}` : ''}</span></span>
  </>
}

function consequence(workspace: string, account: PendingInstallation, t: TFunction<'reviews'>) {
  const count = account.repositoryCount
  const from = typeof count !== 'number' ? '' : count === 1 ? t('github.accountPicker.fromOne') : t('github.accountPicker.fromMany', { count })
  return <>{t('github.accountPicker.consequenceBefore', { workspace })} {from}<strong>{account.accountLogin}</strong>.</>
}

const shorten = (login: string) => login.length > BUTTON_LOGIN_LENGTH ? `${login.slice(0, BUTTON_LOGIN_LENGTH)}…` : login
