import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ChevronDown, ChevronUp, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PolicyStatusMark } from '@/components/policy-status-badge'
import { PolicyVersionCompareTrigger } from '@/components/policy-version-compare'
import { getPolicyLifecycle, type Policy } from '@/libs/policies'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { getAuthorDisplayName, getAuthorRoleLabel } from '@/libs/policies/library'
import { formatDay, type PolicyStatusView } from '@/libs/policies/status-view'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import type { WorkspaceMember } from '@/libs/workspaces/types'
import { useWorkspaceStore } from '@/stores/workspace-store'

const FOLD_CHAR_THRESHOLD = 600
const FOLD_LINE_THRESHOLD = 10

export type PolicyDocumentProps = {
  policy: Policy
  policies: Policy[]
  members: WorkspaceMember[]
  view: PolicyStatusView
  canEdit: boolean
  offline: boolean
  initialExpanded?: boolean
  onEdit: () => void
  /** Rendered below the document text on phone screens so document stays first. */
  mobileTimeline?: ReactNode
}

function shouldFoldText(text: string): boolean {
  if (text.length > FOLD_CHAR_THRESHOLD) return true
  const lineCount = text.split('\n').length
  return lineCount > FOLD_LINE_THRESHOLD
}

function estimateReadingMinutes(chars: number): number {
  return Math.max(1, Math.round(chars / 1000))
}

export function PolicyDocument({
  policy,
  policies,
  members,
  view,
  canEdit,
  offline,
  initialExpanded = false,
  onEdit,
  mobileTimeline,
}: PolicyDocumentProps) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const lifecycle = getPolicyLifecycle(policy)
  const shared = (candidate: Policy) =>
    candidate.labels.filter((label) =>
      policy.labels.some((tag) => tag.toLocaleLowerCase() === label.toLocaleLowerCase()),
    )
  const related = policies.filter((candidate) => candidate.id !== policy.id && shared(candidate).length > 0)
  const firstShared = shared(related[0] ?? policy)[0] ?? policy.labels[0]

  return (
    <article className="policy-docu">
      <h1>{formatPolicyDisplayName(policy.name)}</h1>

      <AuthorByline policy={policy} policies={policies} members={members} workspaceId={workspaceId} />

      <div className="policy-phone-now" aria-label="Current status">
        <PolicyStatusMark status={lifecycle} />
        <div className="policy-phone-now-copy">
          <b>{view.title}</b>
          {policy.effectiveUntil && lifecycle === 'active' && (
            <small>Applies until {formatDay(policy.effectiveUntil)}</small>
          )}
          {policy.effectiveFrom && lifecycle === 'scheduled' && (
            <small>Starts {formatDay(policy.effectiveFrom)}</small>
          )}
        </div>
        <a href="#policy-timeline" className="policy-phone-now-link">Timeline</a>
      </div>

      <section className="policy-text" aria-label="Policy text">
        {policy.description ? (
          <ExpandableText text={policy.description} initialExpanded={initialExpanded} />
        ) : (
          <p className="policy-text-empty">
            No policy text yet.
            {canEdit && (
              <>
                {' '}
                <Button type="button" variant="ghost" size="sm" disabled={offline} onClick={onEdit}>
                  Add a summary
                </Button>
              </>
            )}
          </p>
        )}
      </section>

      {mobileTimeline && <div className="policy-phone-timeline">{mobileTimeline}</div>}

      {related.length > 0 && (
        <section className="policy-related" aria-labelledby="policy-related-title">
          <h2 id="policy-related-title">Shares a label with</h2>
          <ul>
            {related.slice(0, 4).map((item) => {
              const itemLifecycle = getPolicyLifecycle(item)
              const matchedLabel = shared(item)[0]
              const displayName = formatPolicyDisplayName(item.name)
              return (
                <li key={item.id}>
                  <PolicyStatusMark status={itemLifecycle} />
                  <Link to={withWorkspaceId(`/policies/${item.id}`, workspaceId)} title={displayName}>
                    {displayName}
                  </Link>
                  {matchedLabel && <span>{matchedLabel}</span>}
                </li>
              )
            })}
          </ul>
          {related.length > 4 && (
            <Link
              className="policy-related-all"
              to={withWorkspaceId(`/policies?label=${encodeURIComponent(firstShared)}`, workspaceId)}
            >
              See all policies labelled {firstShared}
            </Link>
          )}
        </section>
      )}
    </article>
  )
}

function AuthorByline({
  policy,
  policies,
  members,
  workspaceId,
}: {
  policy: Policy
  policies: Policy[]
  members: WorkspaceMember[]
  workspaceId: string
}) {
  const authorName = getAuthorDisplayName(policy)
  const authorRole = getAuthorRoleLabel(policy)
  const isFormer = policy.createdByRole === null
  const member = members.find((m) => m.userId && m.userId === policy.ownerId)
  const writtenCount = policies.filter((p) => p.ownerId === policy.ownerId).length
  const lifecycle = getPolicyLifecycle(policy)

  return (
    <div className="policy-byline">
      <Popover>
        <PopoverTrigger
          openOnHover
          delay={150}
          className="policy-byline-who"
          aria-label={`About ${authorName}`}
        >
          <span className={isFormer ? 'policy-avatar-former' : undefined}>
            <Avatar name={authorName} src={policy.createdByAvatarUrl} size={32} />
          </span>
          <span className="policy-byline-text">
            <span className="policy-byline-name">{authorName}</span>
            <span className="policy-byline-meta">
              {authorRole ? `${authorRole} · ` : ''}
              wrote this on{' '}
              <time dateTime={policy.createdAt}>{formatDay(policy.createdAt)}</time>
            </span>
          </span>
        </PopoverTrigger>
        <PopoverContent className="policy-author-card" side="bottom" align="start">
          <div className="policy-author-card-head">
            <span className={isFormer ? 'policy-avatar-former' : undefined}>
              <Avatar name={authorName} src={policy.createdByAvatarUrl} size={40} />
            </span>
            <div className="min-w-0">
              <div className="policy-author-card-name">{authorName}</div>
              {authorRole && <div className="policy-author-card-role">{authorRole}</div>}
            </div>
          </div>
          <dl className="policy-author-card-facts">
            <div>
              <dt>Policies written</dt>
              <dd>{writtenCount}</dd>
            </div>
            {member?.createdAt && (
              <div>
                <dt>Member since</dt>
                <dd>{formatDay(member.createdAt)}</dd>
              </div>
            )}
          </dl>
          <Link
            className="policy-author-card-link"
            to={withWorkspaceId(`/policies?author=${encodeURIComponent(policy.ownerId)}`, workspaceId)}
          >
            Show their policies
          </Link>
        </PopoverContent>
      </Popover>

      <div className="policy-byline-facts">
        <span className="policy-byline-version">
          {lifecycle === 'active'
            ? `Showing version ${policy.version}, the one that applies`
            : `Version ${policy.version}`}
        </span>
        <span className="policy-byline-sep" aria-hidden="true" />
        <span className="policy-byline-updated">
          Updated <time dateTime={policy.updatedAt} title={formatDay(policy.updatedAt)}>{formatDay(policy.updatedAt)}</time>
        </span>
        <span className="policy-byline-sep" aria-hidden="true" />
        <PolicyVersionCompareTrigger policy={policy} className="policy-byline-compare" />
      </div>
    </div>
  )
}

/** Safe plain-text renderer shared by the policy page and the preview sheet. */
export function PolicyPlainText({
  text,
  className = 'policy-text-body',
}: {
  text: string
  className?: string
}) {
  return <p className={className}>{text}</p>
}

function ExpandableText({ text, initialExpanded }: { text: string; initialExpanded: boolean }) {
  const canFold = shouldFoldText(text)
  const [expanded, setExpanded] = useState(initialExpanded)
  const folded = canFold && !expanded
  const remainingChars = Math.max(0, text.length - FOLD_CHAR_THRESHOLD)
  const remainingMinutes = estimateReadingMinutes(remainingChars)

  async function copyText() {
    try {
      await navigator.clipboard.writeText(text)
      toast.success('Policy text copied')
    } catch {
      toast.error('Couldn’t copy. Select the text and copy it yourself.')
    }
  }

  return (
    <div className="policy-docu-text-wrap">
      <div className={folded ? 'policy-text-fold' : undefined}>
        <PolicyPlainText text={text} />
      </div>
      <div className="policy-fold-acts">
        {canFold && (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-expanded={expanded}
              onClick={() => setExpanded((prev) => !prev)}
            >
              {expanded ? (
                <>
                  <ChevronUp data-icon="inline-start" aria-hidden="true" />
                  Show less
                </>
              ) : (
                <>
                  <ChevronDown data-icon="inline-start" aria-hidden="true" />
                  Read the rest
                </>
              )}
            </Button>
            {folded && (
              <span className="policy-fold-meta">
                {remainingChars.toLocaleString()} more characters · about {remainingMinutes} min
              </span>
            )}
          </>
        )}
        <Button type="button" variant="ghost" size="sm" className="policy-copy-text" onClick={() => void copyText()}>
          <Copy data-icon="inline-start" aria-hidden="true" />
          Copy text
        </Button>
      </div>
    </div>
  )
}
