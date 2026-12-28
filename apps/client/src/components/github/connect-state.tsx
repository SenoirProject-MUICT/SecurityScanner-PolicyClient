import { useEffect, useRef, type ReactNode } from 'react'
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

const finished: Failure = { illustration: <UnpluggedIllustration />, title: 'GitHub didn’t finish the connection', description: 'Nothing was saved. Try again in a moment.', action: 'Try again', alert: true }
const expired: Failure = { illustration: <UnpluggedIllustration />, title: 'The link from GitHub expired', description: 'GitHub’s link lasts 10 minutes. Start again and finish in one go.', action: 'Start again' }

/** Why GitHub sent the person back without a connection, with the one thing to do next. */
const FAILURES: Record<Exclude<GithubCallbackReason, 'not_admin'>, Failure> = {
  cancelled: { illustration: <ConnectIllustration />, title: 'Nothing was connected', description: 'You left GitHub before choosing an account. You can start again at any time.', action: 'Connect GitHub' },
  approval_requested: { illustration: <WaitingIllustration />, title: 'Waiting for an organization owner', description: `GitHub asked the organization’s owners to approve ${BRAND.name}. When one does, connect again to choose it.`, action: 'Connect GitHub' },
  already_connected: { illustration: <LockedIllustration />, title: 'That account is linked to another workspace', description: 'A GitHub account can belong to one workspace only. Disconnect it there, or choose a different account.', action: 'Choose another account', newAccount: true },
  installation_not_accessible: { illustration: <LockedIllustration />, title: 'You need to be an owner of that GitHub organization', description: 'Only an organization owner can connect it. A personal account can only be connected by its owner. Ask an organization owner to connect it, or choose another account.', action: 'Choose another account', newAccount: true },
  permission_missing: { illustration: <WaitingIllustration />, title: `${BRAND.name} needs one more GitHub permission`, description: `To check who owns an organization, ${BRAND.name} needs the Members permission (read). The platform owner adds it in the GitHub App’s settings, then an owner of the organization approves it on GitHub. You can connect another account meanwhile.`, action: 'Choose another account', newAccount: true, retry: true },
  github_error: finished,
  installation_not_found: finished,
  expired_state: expired,
  invalid_state: expired,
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
  if (!isConfigured) return <NoApp canManage={canManage} />
  if (!canManage) return <NotOwner />
  if (failure && failure !== 'not_admin') return <Failed failure={FAILURES[failure]} isConnecting={isConnecting} onConnect={onConnect} />
  return <Empty isConnecting={isConnecting} takeFocus={takeFocus} onConnect={onConnect} />
}

function connectAction(label: string, isConnecting: boolean, onClick: () => void): StateViewAction {
  return { id: 'connect-github', label: isConnecting ? 'Opening GitHub…' : label, icon: isConnecting ? Spinner : GitPullRequest, busy: isConnecting, onClick }
}

function Spinner({ className }: { className?: string }) {
  return <LoaderCircle aria-hidden="true" className={`${className ?? ''} animate-spin`} />
}

function Empty({ isConnecting, takeFocus, onConnect }: Pick<Props, 'isConnecting' | 'takeFocus' | 'onConnect'>) {
  useEffect(() => { if (takeFocus) document.getElementById('connect-github')?.focus() }, [takeFocus])
  const { visibility } = useGithubAppVisibility()
  const { isPlatformOwner } = usePlatformRole()
  const openSettings = useOpenSettings()
  // A private App can only be installed on its own account, so say who can change that before GitHub does not.
  const privateNote = `Only the account that owns ${BRAND.name}’s private GitHub App can be connected.`
  const quiet = visibility !== 'private' ? 'GitHub opens in this tab and asks which account.'
    : isPlatformOwner ? <>{privateNote} <button type="button" className="pk-link" onClick={(event) => openSettings('admin-github', event.currentTarget)}>Make it public</button></>
    : `${privateNote} Ask the platform owner to make it public.`
  return <StateView kind="empty" illustration={<ConnectIllustration />} title="See scan results for your pull requests"
    description="Connect the GitHub account or organization this workspace works in, and its pull requests appear here."
    action={connectAction('Connect GitHub', isConnecting, () => onConnect())} quiet={quiet} />
}

function Failed({ failure, isConnecting, onConnect }: { failure: Failure } & Pick<Props, 'isConnecting' | 'onConnect'>) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [failure])
  return <StateView kind={failure.alert ? 'error' : 'empty'} headingRef={heading} illustration={failure.illustration} title={failure.title} description={failure.description}
    action={connectAction(failure.action, isConnecting, () => onConnect({ newAccount: failure.newAccount }))}
    secondaryAction={failure.retry ? { label: 'Try again', onClick: () => onConnect() } : undefined} />
}

/** Owners are named, never by email address, so a member knows whom to ask. */
function NotOwner() {
  const { members, isLoading } = useWorkspaceMembers()
  const names = members.filter((member) => member.role === 'owner' && member.status === 'active' && member.name && !member.name.includes('@')).map((member) => member.name)
  if (isLoading) return null
  return <StateView kind="empty" illustration={<WaitingIllustration />} title="GitHub isn’t connected yet"
    description={`Only a workspace owner can connect it. ${names.length ? `Ask ${formatDisjunction(names)}.` : 'Ask one to connect it.'}`} />
}

function NoApp({ canManage }: { canManage: boolean }) {
  const openSettings = useOpenSettings()
  const { isPlatformOwner, isLoading } = usePlatformRole()
  if (isLoading) return null
  if (isPlatformOwner) return <StateView kind="empty" illustration={<KeyIllustration />} title="Set up GitHub for this server first"
    description={`Register ${BRAND.name}’s GitHub App once. After that, each workspace connects its own account.`}
    action={{ label: 'Set up the GitHub App', onClick: () => openSettings('admin-github') }} />
  if (!canManage) return <NotOwner />
  return <StateView kind="empty" illustration={<WaitingIllustration />} title="GitHub isn’t available on this server yet"
    description={`The person who runs your ${BRAND.name} server has to set it up first. Ask them to add ${BRAND.name}’s GitHub App.`} />
}
