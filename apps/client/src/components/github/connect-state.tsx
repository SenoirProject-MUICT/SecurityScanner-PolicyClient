import { useEffect, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { GitPullRequest, LoaderCircle } from 'lucide-react'
import { StateView, type StateViewAction } from '@/components/state-view/state-view'
import { ConnectIllustration } from '@/components/illustrations/connect-illustration'
import { KeyIllustration } from '@/components/illustrations/key-illustration'
import { LockedIllustration } from '@/components/illustrations/locked-illustration'
import { UnpluggedIllustration } from '@/components/illustrations/unplugged-illustration'
import { WaitingIllustration } from '@/components/illustrations/waiting-illustration'
import { useOpenSettings } from '@/components/shell/open-settings'
import { BRAND } from '@/constants/brand'
import { formatDisjunction } from '@/libs/format'
import { usePlatformRole } from '@/libs/platform/hooks'
import { useGithubAppVisibility } from '@/libs/repositories/hooks'
import type { GithubCallbackReason } from '@/libs/repositories/callback'
import type { ConnectOptions } from '@/libs/repositories/types'
import { useWorkspaceMembers } from '@/libs/workspaces/hooks'

type Failure = { illustration: ReactNode; title: string; description: string; action: string; alert?: boolean; newAccount?: boolean; retry?: boolean }

function failureCopy(t: TFunction<'reviews'>): Record<Exclude<GithubCallbackReason, 'not_admin'>, Failure> {
  const finished: Failure = { illustration: <UnpluggedIllustration />, title: t('github.connectState.finishedTitle'), description: t('github.connectState.finishedBody'), action: t('repositories.tryAgain'), alert: true }
  const expired: Failure = { illustration: <UnpluggedIllustration />, title: t('github.connectState.expiredTitle'), description: t('github.connectState.expiredBody'), action: t('github.connectState.startAgain') }
  return {
    cancelled: { illustration: <ConnectIllustration />, title: t('github.connectState.cancelledTitle'), description: t('github.connectState.cancelledBody'), action: t('repositories.connect') },
    approval_requested: { illustration: <WaitingIllustration />, title: t('github.connectState.approvalTitle'), description: t('github.connectState.approvalBody', { brand: BRAND.name }), action: t('repositories.connect') },
    already_connected: { illustration: <LockedIllustration />, title: t('github.connectState.alreadyTitle'), description: t('github.connectState.alreadyBody'), action: t('github.connectState.chooseAnother'), newAccount: true },
    installation_not_accessible: { illustration: <LockedIllustration />, title: t('github.connectState.notOwnerTitle'), description: t('github.connectState.notOwnerBody'), action: t('github.connectState.chooseAnother'), newAccount: true },
    permission_missing: { illustration: <WaitingIllustration />, title: t('github.connectState.permissionTitle', { brand: BRAND.name }), description: t('github.connectState.permissionBody', { brand: BRAND.name }), action: t('github.connectState.chooseAnother'), newAccount: true, retry: true },
    github_error: finished,
    installation_not_found: finished,
    expired_state: expired,
    invalid_state: expired,
  }
}

type Props = {
  canManage: boolean
  isConfigured: boolean
  isConnecting: boolean
  /** What GitHub sent the person back with, when it was not a connection. */
  failure?: GithubCallbackReason
  /** Take focus when whatever had it (a picker, a dialog) has just gone away. */
  takeFocus?: boolean
  onConnect: (options?: ConnectOptions) => void
}

/** What the Repository page says while the workspace has no GitHub account: one state, at most one action. */
export function GithubConnectState({ canManage, isConfigured, isConnecting, failure, takeFocus, onConnect }: Props) {
  const { t } = useTranslation('reviews')
  if (!isConfigured) return <NoApp canManage={canManage} />
  if (!canManage) return <NotOwner />
  if (failure && failure !== 'not_admin') return <Failed failure={failureCopy(t)[failure]} isConnecting={isConnecting} onConnect={onConnect} />
  return <Empty isConnecting={isConnecting} takeFocus={takeFocus} onConnect={onConnect} />
}

function connectAction(label: string, isConnecting: boolean, onClick: () => void, t: TFunction<'reviews'>): StateViewAction {
  return { id: 'connect-github', label: isConnecting ? t('github.connectState.openingGithub') : label, icon: isConnecting ? Spinner : GitPullRequest, busy: isConnecting, onClick }
}

function Spinner({ className }: { className?: string }) {
  return <LoaderCircle aria-hidden="true" className={`${className ?? ''} animate-spin`} />
}

function Empty({ isConnecting, takeFocus, onConnect }: Pick<Props, 'isConnecting' | 'takeFocus' | 'onConnect'>) {
  const { t } = useTranslation('reviews')
  useEffect(() => { if (takeFocus) document.getElementById('connect-github')?.focus() }, [takeFocus])
  const { visibility } = useGithubAppVisibility()
  const { isPlatformOwner } = usePlatformRole()
  const openSettings = useOpenSettings()
  // A private App can only be installed on its own account, so say who can change that before GitHub does not.
  const privateNote = t('github.connectState.privateNote', { brand: BRAND.name })
  const quiet = visibility !== 'private' ? t('github.connectState.githubOpens')
    : isPlatformOwner ? <>{privateNote} <button type="button" className="pk-link" onClick={(event) => openSettings('admin-github', event.currentTarget)}>{t('github.connectState.makePublic')}</button></>
    : t('github.connectState.privateAskOwner', { brand: BRAND.name })
  return <StateView kind="empty" illustration={<ConnectIllustration />} title={t('github.connectState.emptyTitle')}
    description={t('github.connectState.emptyBody')}
    action={connectAction(t('repositories.connect'), isConnecting, () => onConnect(), t)} quiet={quiet} />
}

function Failed({ failure, isConnecting, onConnect }: { failure: Failure } & Pick<Props, 'isConnecting' | 'onConnect'>) {
  const { t } = useTranslation('reviews')
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [failure])
  return <StateView kind={failure.alert ? 'error' : 'empty'} headingRef={heading} illustration={failure.illustration} title={failure.title} description={failure.description}
    action={connectAction(failure.action, isConnecting, () => onConnect({ newAccount: failure.newAccount }), t)}
    secondaryAction={failure.retry ? { label: t('repositories.tryAgain'), onClick: () => onConnect() } : undefined} />
}

/** Owners are named, never by email address, so a member knows whom to ask. */
function NotOwner() {
  const { t } = useTranslation('reviews')
  const { members, isLoading } = useWorkspaceMembers()
  const names = members.filter((member) => member.role === 'owner' && member.status === 'active' && member.name && !member.name.includes('@')).map((member) => member.name)
  if (isLoading) return null
  return <StateView kind="empty" illustration={<WaitingIllustration />} title={t('github.connectState.notOwnerStateTitle')}
    description={names.length ? t('github.connectState.notOwnerStateAsk', { names: formatDisjunction(names) }) : t('github.connectState.notOwnerStateBody')} />
}

function NoApp({ canManage }: { canManage: boolean }) {
  const { t } = useTranslation('reviews')
  const openSettings = useOpenSettings()
  const { isPlatformOwner, isLoading } = usePlatformRole()
  if (isLoading) return null
  if (isPlatformOwner) return <StateView kind="empty" illustration={<KeyIllustration />} title={t('github.connectState.setupTitle')}
    description={t('github.connectState.setupBody', { brand: BRAND.name })}
    action={{ label: t('github.connectState.setupAction'), onClick: () => openSettings('admin-github') }} />
  if (!canManage) return <NotOwner />
  return <StateView kind="empty" illustration={<WaitingIllustration />} title={t('github.connectState.unavailableTitle')}
    description={t('github.connectState.unavailableBody', { brand: BRAND.name })} />
}
