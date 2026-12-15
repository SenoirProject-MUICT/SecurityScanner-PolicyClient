import { useEffect, useId, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SectionHeading } from '@/components/app-shell'
import { Skeleton } from '@/components/ui/skeleton'
import { POLICY_STARTERS, type PolicyStarter } from '@/constants/policy-starters'
import { useGithubStatus, useRepositoryConnections } from '@/libs/repositories/hooks'
import { useWorkspaceJoinCodes, useWorkspaceMembers } from '@/libs/workspaces/hooks'
import { rememberSetupCardShown, wasSetupCardShown } from '@/libs/policies/overview-cards'
import { useAuth } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

type Props = {
  workspaceName: string
  /** Inviting and finishing setup are the owner's; a security admin or reviewer joined instead. */
  isOwner: boolean
  /** Reviewers never create, so the first-policy step shows copy instead of controls. */
  canCreate: boolean
  onCreatePolicy: (starter?: PolicyStarter) => void
  onNavigate: (path: string) => void
}

/**
 * The Overview of a workspace with no policies: setup in order, with the first policy as the
 * one thing to do now. The dashboard replaces it once there is a policy.
 */
export function GettingStarted({ workspaceName, isOwner, canCreate, onCreatePolicy, onNavigate }: Props) {
  const team = useTeamStep(isOwner)
  const github = useGithubStep(isOwner)
  const progressKey = useSetupKey()

  // Remember who started setup here, so the dashboard can offer the next step later.
  useEffect(() => {
    if (isOwner && !localStorage.getItem(progressKey)) localStorage.setItem(progressKey, 'open')
  }, [isOwner, progressKey])

  return <section aria-label="Getting started" className="getting-started">
    <SectionHeading title={`Set up ${workspaceName}`} clampTitle />
    <SetupCount done={team.done ? 2 : 1} isLoading={team.isLoading} />
    <ol className="setup-steps">
      <li><div className="setup-row is-done"><StepMark done /><strong>{isOwner ? 'Workspace created' : 'Workspace joined'}<span className="sr-only">, done</span></strong></div></li>
      <li aria-current="step">
        {canCreate ? <div className="setup-current">
          <StepMark />
          <h2>Add your first policy</h2>
          <p>A rule your team agrees to follow.</p>
          <Button className="primary-action" onClick={() => onCreatePolicy()}><Plus data-icon="inline-start" /> Create policy</Button>
          <details>
            <summary><span>Start from an example</span><ChevronDown aria-hidden="true" /></summary>
            <ul>
              {POLICY_STARTERS.map((starter) => <li key={starter.name}><button type="button" onClick={() => onCreatePolicy(starter)}>{starter.name}</button></li>)}
              <li><button type="button" onClick={() => onNavigate('/assistant')}>Draft from a description</button></li>
            </ul>
          </details>
        </div> : <div className="setup-current">
          <StepMark />
          <h2>No policies yet</h2>
          <p>A security admin or the workspace owner will add the first one. You can read and follow along here.</p>
        </div>}
      </li>
      <li><StepLink {...team} onClick={isOwner ? () => onNavigate('/workspace-management?section=members') : undefined} /></li>
      <li><StepLink {...github} onClick={() => onNavigate('/repositories')} /></li>
    </ol>
  </section>
}

/**
 * Stands in while a workspace that was empty last time loads. It has the shape of the setup screen
 * and none of its words, as someone may have added a policy since.
 */
export function GettingStartedLoading() {
  return <div className="getting-started getting-started-loading" role="status">
    <span className="sr-only">Loading workspace setup…</span>
    <div aria-hidden="true">
      <div className="section-heading"><Skeleton className="loading-setup-title" /></div>
      <div className="setup-count"><span className="setup-bar">{[1, 2, 3].map((step) => <i key={step} />)}</span><Skeleton className="loading-setup-count" /></div>
      <ol className="setup-steps">
        <li><LoadingStep className="is-done" /></li>
        <li>
          <div className="setup-current">
            <Skeleton className="loading-setup-mark" />
            <Skeleton className="loading-setup-line" />
            <Skeleton className="loading-setup-detail" />
            <Skeleton className="loading-setup-button" />
            <Skeleton className="loading-setup-summary" />
          </div>
        </li>
        <li><LoadingStep hasDetail /></li>
        <li><LoadingStep hasDetail /></li>
      </ol>
    </div>
  </div>
}

function LoadingStep({ className = '', hasDetail = false }: { className?: string; hasDetail?: boolean }) {
  return <div className={`setup-row ${className}`}>
    <Skeleton className="loading-setup-mark" />
    <span><Skeleton className="loading-setup-line" />{hasDetail && <Skeleton className="loading-setup-subline" />}</span>
  </div>
}

/**
 * One line on the dashboard for the step still left after the first policy. Only for the owner
 * who started setup in this browser — inviting people is theirs alone — and gone once someone
 * else is in the workspace.
 */
export function SetupNextStep({ isOwner, onNavigate }: Pick<Props, 'isOwner' | 'onNavigate'>) {
  const team = useTeamStep(isOwner)
  const progressKey = useSetupKey()
  const { user } = useAuth()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const [dismissed, setDismissed] = useState(false)
  const progressOpen = localStorage.getItem(progressKey) === 'open'
  const enabled = isOwner && !dismissed && progressOpen
  const loading = team.isLoading
  const shown = enabled && !loading && !team.error && !team.done
  // Before the team request answers, hold the card's own shape only if it was here last visit.
  // Reserving it every time would leave a gap for people whose setup is finished and for whom the
  // setup flag is still 'open'.
  const remembered = enabled && wasSetupCardShown(user?.id, workspaceId)

  useEffect(() => {
    if (dismissed || !progressOpen) { rememberSetupCardShown(user?.id, workspaceId, false); return }
    // Someone else's workspace (or a role we do not know yet) says nothing about the card.
    if (!isOwner) return
    if (!loading) rememberSetupCardShown(user?.id, workspaceId, shown)
  }, [dismissed, progressOpen, isOwner, loading, shown, user?.id, workspaceId])

  if (!enabled || (loading && !remembered) || team.error || team.done) return null

  function hide() {
    rememberSetupCardShown(user?.id, workspaceId, false)
    localStorage.setItem(progressKey, 'hidden')
    // This button is about to disappear; leave keyboard users on the page's main action.
    document.querySelector<HTMLElement>('.section-heading button')?.focus()
    setDismissed(true)
  }

  return <aside className="setup-next" aria-label="Finish setting up" aria-busy={loading || undefined}>
    <SetupCount done={2} isLoading={loading} />
    <p><strong>Next: invite your team</strong><span>{team.detail}</span></p>
    <Button variant="outline" disabled={loading} onClick={() => onNavigate('/workspace-management?section=members')}>Invite people</Button>
    <Button variant="ghost" disabled={loading} onClick={hide}>Hide</Button>
  </aside>
}

/** Workspace, first policy and team. GitHub is optional, so it is not counted. */
function SetupCount({ done, isLoading = false }: { done: number; isLoading?: boolean }) {
  return <div className="setup-count">
    <span className="setup-bar" aria-hidden="true">{[1, 2, 3].map((step) => <i key={step} data-done={!isLoading && step <= done ? '' : undefined} />)}</span>
    <span>{isLoading ? 'Checking…' : `${done} of 3 done`}</span>
  </div>
}

function StepMark({ done = false }: { done?: boolean }) {
  return <span className="setup-step-mark" aria-hidden="true">{done && <Check />}</span>
}

/** A step that is not the current one: short, quiet, and still a way in. Without an action it is just a status line. */
function StepLink({ title, detail, done, onClick }: { title: string; detail: string; done: boolean; onClick?: () => void }) {
  const id = useId()
  const mark = <StepMark done={done} />
  const copy = <span>
    <strong id={`${id}-title`}>{title}{done && <span className="sr-only">, done</span>}</strong>
    {!done && <small id={`${id}-detail`}>{detail}</small>}
  </span>
  if (!onClick) return <div className={`setup-row${done ? ' is-done' : ''}`}>{mark}{copy}</div>
  return <button type="button" className={`setup-row${done ? ' is-done' : ''}`} aria-labelledby={`${id}-title`} aria-describedby={done ? undefined : `${id}-detail`} onClick={onClick}>
    {mark}
    {copy}
    <ChevronRight aria-hidden="true" />
  </button>
}

function useSetupKey() {
  const { user } = useAuth()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  return `policydesk-setup:v1:${user?.id}:${workspaceId}`
}

/** Read from the member list and join codes, never from what the user has clicked. */
function useTeamStep(isOwner: boolean) {
  const { user } = useAuth()
  const members = useWorkspaceMembers()
  const joinCodes = useWorkspaceJoinCodes()
  const [now] = useState(() => Date.now())

  const others = members.members.filter((member) => member.userId !== user?.id && member.status !== 'disabled')
  const invited = others.filter((member) => member.status === 'invited').length
  const people = others.length - invited + 1
  const hasOpenCode = joinCodes.codes.some((code) => !code.revokedAt && Date.parse(code.expiresAt) > now)
  const done = others.length > 0

  return {
    done,
    isLoading: members.isLoading,
    error: members.error,
    title: done ? (people > 1 ? `${people} people in this workspace` : `${invited} ${invited === 1 ? 'invitation' : 'invitations'} pending`) : isOwner ? 'Invite your team' : 'Meet your team',
    detail: members.isLoading ? 'Checking…'
      : members.error ? 'Couldn’t check who is here'
      : hasOpenCode ? 'Join code not used yet'
      : 'Only you so far',
  }
}

function useGithubStep(isOwner: boolean) {
  const status = useGithubStatus()
  const repositories = useRepositoryConnections()
  const linked = repositories.connections.flatMap((connection) => connection.repositories).filter((repository) => repository.isLinked).length
  const done = linked > 0

  return {
    done,
    title: done ? `${linked} ${linked === 1 ? 'repository' : 'repositories'} linked` : 'Connect GitHub',
    detail: repositories.isLoading || status.isLoading ? 'Optional · checking…'
      : repositories.error ? 'Optional · couldn’t check'
      : repositories.connections.length ? 'Optional · no repositories linked yet'
      : !status.configured ? 'Optional · not set up here'
      : isOwner ? 'Optional · for code review'
      : 'Optional · the owner connects it',
  }
}
