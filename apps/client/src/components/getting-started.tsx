import { useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { Check, ChevronDown, ChevronRight, Plus } from 'lucide-react'
import { GithubIcon } from '@/components/github-icon'
import { Button } from '@/components/ui/button'
import { SectionHeading } from '@/components/app-shell'
import { Skeleton } from '@/components/ui/skeleton'
import { POLICY_STARTERS, type PolicyStarter } from '@/constants/policy-starters'
import { useGithubStatus, useRepositoryConnections } from '@/libs/repositories/hooks'
import { serializeSetupGuide } from '@/libs/shell-cards/snooze'
import { readStored, writeStored } from '@/libs/shell-cards/storage'
import { useTeamStep } from '@/libs/shell-cards/team-step'
import { useAuth } from '@/stores/auth-store'
import { setupGuideKey } from '@/libs/shell-cards/storage'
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
  const { t } = useTranslation('policies')
  const team = useTeamStep(isOwner)
  const github = useGithubStep(isOwner)
  const progressKey = useSetupKey()
  const examples = useRef<HTMLDetailsElement>(null)
  const [params, setParams] = useSearchParams()
  const wantsExamples = params.get('examples') === '1'

  // The sidebar's "Use an example" lands here asking for the starter choices: open them and move to the first.
  useEffect(() => {
    if (!wantsExamples) return
    if (examples.current) examples.current.open = true
    examples.current?.querySelector<HTMLElement>('li button')?.focus()
    setParams((current) => { const next = new URLSearchParams(current); next.delete('examples'); return next }, { replace: true })
  }, [wantsExamples, setParams])

  // Remember who started setup here, so the dashboard can offer the next step later.
  useEffect(() => {
    if (isOwner && !readStored(progressKey)) writeStored(progressKey, serializeSetupGuide({ state: 'open' }))
  }, [isOwner, progressKey])

  return <section aria-label={t('overview.setup.aria')} className="getting-started">
    <SectionHeading title={t('overview.setup.title', { name: workspaceName })} clampTitle />
    <SetupCount done={team.done ? 2 : 1} isLoading={team.isLoading} />
    <ol className="setup-steps">
      <li><div className="setup-row is-done"><StepMark done /><strong>{isOwner ? t('overview.setup.created') : t('overview.setup.joined')}<span className="sr-only">{t('overview.setup.doneSuffix')}</span></strong></div></li>
      <li aria-current="step">
        {canCreate ? <div className="setup-current">
          <StepMark />
          <h2>{t('overview.setup.firstPolicyTitle')}</h2>
          <p>{t('overview.setup.firstPolicyBody')}</p>
          <Button size="page" className="primary-action" onClick={() => onCreatePolicy()}><Plus data-icon="inline-start" /> {t('overview.setup.createPolicy')}</Button>
          <details ref={examples}>
            <summary><span>{t('overview.setup.examples')}</span><ChevronDown aria-hidden="true" /></summary>
            <ul>
              {POLICY_STARTERS.map((starter) => <li key={starter.name}><button type="button" onClick={() => onCreatePolicy(starter)}>{starter.name}</button></li>)}
              <li><button type="button" onClick={() => onNavigate('/assistant')}>{t('overview.setup.draftFromDescription')}</button></li>
            </ul>
          </details>
        </div> : <div className="setup-current">
          <StepMark />
          <h2>{t('overview.setup.noneTitle')}</h2>
          <p>{t('overview.setup.noneBody')}</p>
        </div>}
      </li>
      <li><StepLink {...team} onClick={isOwner ? () => onNavigate('/workspace-management?section=members') : undefined} /></li>
      <li><StepLink {...github} icon={<GithubIcon className="size-4 shrink-0" aria-hidden="true" />} onClick={() => onNavigate('/repositories')} /></li>
    </ol>
  </section>
}

/**
 * Stands in while a workspace that was empty last time loads. It has the shape of the setup screen
 * and none of its words, as someone may have added a policy since.
 */
export function GettingStartedLoading() {
  const { t } = useTranslation('policies')
  return <div className="getting-started getting-started-loading" role="status">
    <span className="sr-only">{t('overview.setup.loading')}</span>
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

/** Workspace, first policy and team. GitHub is optional, so it is not counted. */
function SetupCount({ done, isLoading = false }: { done: number; isLoading?: boolean }) {
  const { t } = useTranslation('policies')
  return <div className="setup-count">
    <span className="setup-bar" aria-hidden="true">{[1, 2, 3].map((step) => <i key={step} data-done={!isLoading && step <= done ? '' : undefined} />)}</span>
    <span>{isLoading ? t('overview.setup.checking') : t('overview.setup.progress', { done })}</span>
  </div>
}

function StepMark({ done = false }: { done?: boolean }) {
  return <span className="setup-step-mark" aria-hidden="true">{done && <Check />}</span>
}

/** A step that is not the current one: short, quiet, and still a way in. Without an action it is just a status line. */
function StepLink({ title, detail, done, icon, onClick }: { title: string; detail: string; done: boolean; icon?: React.ReactNode; onClick?: () => void }) {
  const { t } = useTranslation('policies')
  const id = useId()
  const mark = <StepMark done={done} />
  const copy = <span>
    <strong id={`${id}-title`} className="inline-flex items-center gap-1.5">{icon}{title}{done && <span className="sr-only">{t('overview.setup.doneSuffix')}</span>}</strong>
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
  return setupGuideKey(user?.id, workspaceId)
}

function useGithubStep(isOwner: boolean) {
  const { t } = useTranslation('policies')
  const status = useGithubStatus()
  const repositories = useRepositoryConnections()
  const linked = repositories.connections.flatMap((connection) => connection.repositories).filter((repository) => repository.isLinked).length
  const done = linked > 0

  return {
    done,
    title: done
      ? t(linked === 1 ? 'overview.setup.repoLinkedOne' : 'overview.setup.repoLinkedMany', { n: linked })
      : t('overview.setup.connectGithub'),
    detail: repositories.isLoading || status.isLoading ? t('overview.setup.optionalChecking')
      : repositories.error ? t('overview.setup.optionalCantCheck')
      : repositories.connections.length ? t('overview.setup.optionalNoRepos')
      : !status.configured ? t('overview.setup.optionalNotSetUp')
      : isOwner ? t('overview.setup.optionalScan')
      : t('overview.setup.optionalOwnerConnects'),
  }
}
