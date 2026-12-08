import { useId, useState, type ReactNode } from 'react'
import { ArrowRight, Check, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SectionHeading } from '@/components/app-shell'
import { POLICY_STARTERS, type PolicyStarter } from '@/constants/policy-starters'
import { useGithubStatus, useRepositoryConnections } from '@/libs/repositories/hooks'
import { useWorkspaceJoinCodes, useWorkspaceMembers } from '@/libs/workspaces/hooks'
import { useAuth } from '@/stores/auth-store'

type Props = {
  workspaceName: string
  isAdmin: boolean
  onCreatePolicy: (starter?: PolicyStarter) => void
  onNavigate: (path: string) => void
}

/** The Overview of a workspace with no policies. The dashboard replaces it once there is one. */
export function GettingStarted({ workspaceName, isAdmin, onCreatePolicy, onNavigate }: Props) {
  const id = useId()
  return <section aria-label="Getting started" className="getting-started">
    <SectionHeading
      title={`Add the first policy to ${workspaceName}`}
      description="A policy is a rule your team follows: what it covers and when it applies."
      action={<Button className="primary-action" onClick={() => onCreatePolicy()}><Plus data-icon="inline-start" /> Create policy</Button>}
    />
    <div className="getting-started-layout">
      <div className="getting-started-examples">
        <h2>Or start from an example</h2>
        <p>It opens in the editor, so you can change it before saving.</p>
        <ul className="policy-starters">
          {POLICY_STARTERS.map((starter, index) => <li key={starter.name}>
            <button type="button" aria-labelledby={`${id}-name-${index}`} aria-describedby={`${id}-text-${index}`} onClick={() => onCreatePolicy(starter)}>
              <strong id={`${id}-name-${index}`}>{starter.name}</strong>
              <span id={`${id}-text-${index}`}>{starter.description}</span>
              <ArrowRight aria-hidden="true" />
            </button>
          </li>)}
        </ul>
        <Button variant="link" className="getting-started-link" onClick={() => onNavigate('/assistant')}>Draft one from a description</Button>
      </div>
      <SetupProgress isAdmin={isAdmin} onNavigate={onNavigate} />
    </div>
  </section>
}

type Step = { title: string; detail: string; state: 'done' | 'current' | 'todo'; optional?: boolean; action?: ReactNode }

/** Setup in order, with each state read from the workspace itself. */
function SetupProgress({ isAdmin, onNavigate }: Pick<Props, 'isAdmin' | 'onNavigate'>) {
  const titleId = useId()
  const [now] = useState(() => Date.now())
  const { user } = useAuth()
  const members = useWorkspaceMembers()
  const joinCodes = useWorkspaceJoinCodes()
  const github = useGithubStatus()
  const repositories = useRepositoryConnections()

  const others = members.members.filter((member) => member.userId !== user?.id && member.status !== 'disabled')
  const invited = others.filter((member) => member.status === 'invited').length
  const hasOpenCode = joinCodes.codes.some((code) => !code.revokedAt && Date.parse(code.expiresAt) > now)
  const teamDetail = members.isLoading ? 'Checking…'
    : members.error ? 'Couldn’t check who is here.'
    : others.length > invited ? `${others.length - invited + 1} people are in this workspace.`
    : invited ? `${invited} ${invited === 1 ? 'invitation' : 'invitations'} waiting to be accepted.`
    : hasOpenCode ? 'Join code created. Nobody has used it yet.'
    : 'Only you so far.'

  const connection = repositories.connections[0]
  const linked = repositories.connections.flatMap((item) => item.repositories).filter((repository) => repository.isLinked).length
  const githubDetail = repositories.isLoading || github.isLoading ? 'Checking…'
    : repositories.error ? 'Couldn’t check the connection.'
    : linked ? `${linked} ${linked === 1 ? 'repository' : 'repositories'} linked.`
    : connection ? `Connected to ${connection.accountLogin}. No repositories linked yet.`
    : !github.configured ? 'Not set up on this installation yet.'
    : isAdmin ? 'See pull requests that are waiting for review.'
    : 'A workspace admin can connect it.'

  const link = (label: string, path: string) => <Button variant="link" className="getting-started-link" onClick={() => onNavigate(path)}>{label}</Button>
  const steps: Step[] = [
    { title: isAdmin ? 'Create the workspace' : 'Join the workspace', detail: isAdmin ? 'You are its admin.' : 'You joined as a member.', state: 'done' },
    { title: 'Add a first policy', detail: 'Create one, or use an example.', state: 'current' },
    { title: isAdmin ? 'Invite your team' : 'Meet your team', detail: teamDetail, state: others.length ? 'done' : 'todo', action: link(isAdmin ? 'Invite people' : 'View team', '/team') },
    { title: 'Connect GitHub', detail: githubDetail, state: linked ? 'done' : 'todo', optional: true, action: link('Open Code review', '/repositories') },
  ]
  const required = steps.filter((step) => !step.optional)

  return <aside className="setup-progress" aria-labelledby={titleId}>
    <div className="setup-progress-heading">
      <h2 id={titleId}>Workspace setup</h2>
      {!members.isLoading && <span>{required.filter((step) => step.state === 'done').length} of {required.length} done</span>}
    </div>
    <ol>
      {steps.map((step) => <li key={step.title} data-state={step.state} aria-current={step.state === 'current' ? 'step' : undefined}>
        <span className="setup-step-mark" aria-hidden="true">{step.state === 'done' && <Check />}</span>
        <div>
          <strong>{step.title}{step.optional && <small>Optional</small>}{step.state === 'done' && <span className="sr-only">, done</span>}</strong>
          <span>{step.detail}</span>
          {step.action}
        </div>
      </li>)}
    </ol>
  </aside>
}
