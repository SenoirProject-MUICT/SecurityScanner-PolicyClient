import { useId, useRef, useState } from 'react'
import { ArrowUpRight, Ellipsis, ListChecks, Merge, Pencil, Trash2, X } from 'lucide-react'
import { Link } from 'react-router'
import { PolicyStatusMark } from '@/components/policy-status-badge'
import '@/components/policy-label-badge.css'
import { SeverityWord } from '@/components/scan-reviews/severity'
import { LabelsIllustration } from '@/components/illustrations/labels-illustration'
import { StateNotice, StateView } from '@/components/state-view/state-view'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { getPolicyLifecycle, policySeverity, type Policy } from '@/libs/policies'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { formatEditedDate, getLifecycleEntryLabel } from '@/libs/policies/library'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { useWorkspaceStore } from '@/stores/workspace-store'
import type { LabelColor } from '@/libs/labels/types'
import { LabelDot } from '@/components/label-dot'
import { policyCountText, type LabelEntry } from './types'

const PAGE_SIZE = 8
const createdDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

type Props = {
  entry: LabelEntry
  /** The stored colour of another label on a policy. */
  colorOf: (name: string) => LabelColor | undefined
  canManage: boolean
  /** A narrow page puts the main buttons at the bottom and shows less about each policy. */
  narrow: boolean
  policiesLoading: boolean
  policiesError: string
  onRetryPolicies: () => void
  onEdit: () => void
  onDelete: () => void
  /** Missing when there is no other label. */
  onMerge?: () => void
  onShowPolicies: () => void
  onChoose: () => void
  onRemovePolicy: (policy: Policy) => void
  /** The policy whose label is being removed right now. */
  removingId: string
}

/** The open label: what it is and every policy that uses it. */
export function LabelDetail({ entry, colorOf, canManage, narrow, policiesLoading, policiesError, onRetryPolicies, onEdit, onDelete, onMerge, onShowPolicies, onChoose, onRemovePolicy, removingId }: Props) {
  const { name, record, policies } = entry
  const headingId = useId()
  const [showAll, setShowAll] = useState(false)
  // Delete moves focus to its window, so the menu must not take it back.
  const returnFocus = useRef(true)
  const countsKnown = !policiesLoading && !policiesError
  const shown = showAll ? policies : policies.slice(0, PAGE_SIZE)
  const facts = [
    countsKnown ? policies.length ? policyCountText(policies.length) : 'No policies' : '—',
    record ? `Created by ${record.createdBy}` : 'Added on a policy',
    record ? createdDate.format(new Date(record.createdAt)) : '',
  ].filter(Boolean)

  const actions = canManage && <div className={narrow ? 'labels-dock' : 'labels-pane-actions'}>
    {narrow && <Button id="labels-choose" disabled={!countsKnown} onClick={onChoose}>Choose policies</Button>}
    <Button variant="outline" data-label-edit={name} onClick={onEdit}><Pencil data-icon="inline-start" aria-hidden="true" />Edit</Button>
    <DropdownMenu onOpenChange={(next) => { if (next) returnFocus.current = true }}>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={`More actions for ${name}`} data-label-more={name} />}><Ellipsis aria-hidden="true" /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52" finalFocus={() => returnFocus.current}>
        {onMerge && <DropdownMenuItem disabled={!countsKnown} onClick={() => { returnFocus.current = false; onMerge() }}><Merge aria-hidden="true" />Merge into another label…</DropdownMenuItem>}
        {countsKnown && policies.length > 0 && <DropdownMenuItem onClick={onShowPolicies}><ArrowUpRight aria-hidden="true" />Show in Policies</DropdownMenuItem>}
        {(onMerge || (countsKnown && policies.length > 0)) && <DropdownMenuSeparator />}
        <DropdownMenuItem className="context-menu-danger" disabled={!countsKnown} onClick={() => { returnFocus.current = false; onDelete() }}><Trash2 aria-hidden="true" />Delete label…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>

  return <section className="labels-pane" aria-labelledby={headingId}>
    <div className="labels-pane-head">
      <h2 id={headingId} tabIndex={-1} data-label-heading={name}><LabelDot name={name} color={record?.color} />{name}</h2>
      {!narrow && actions}
    </div>
    {record?.description && <p className="labels-description">{record.description}</p>}
    <p className="labels-facts">{facts.map((fact) => <span key={fact}>{fact}</span>)}</p>

    {policiesError ? <StateNotice kind="error" message="Couldn’t load the policies." action={{ label: 'Try again', onClick: onRetryPolicies }} />
      : policiesLoading ? <div className="labels-policies-loading" role="status" aria-label="Loading policies"><Skeleton className="h-4 w-3/5" /><Skeleton className="h-4 w-2/5" /></div>
        : policies.length === 0 ? <StateView kind="empty" size="section" headingLevel={3} title="No policies use this label"
          illustration={<LabelsIllustration />}
          description={canManage ? 'Choose the policies it belongs to, or delete it.' : 'It shows up here once a policy uses it.'}
          action={canManage && !narrow ? { id: 'labels-choose', label: 'Choose policies', onClick: onChoose } : undefined}
          secondaryAction={canManage && !narrow ? { label: 'Delete label', onClick: onDelete } : undefined} />
          : <>
            <div className="labels-section">
              <h3>Policies</h3>
              {canManage && !narrow && <Button id="labels-choose" variant="ghost" size="sm" onClick={onChoose}><ListChecks data-icon="inline-start" aria-hidden="true" />Choose policies</Button>}
            </div>
            <ul className="labels-policies" aria-label="Policies">
              {shown.map((policy) => <LabelPolicy key={policy.id} policy={policy} labelName={name} colorOf={colorOf} narrow={narrow}
                onRemove={canManage ? () => onRemovePolicy(policy) : undefined} removing={removingId === policy.id} />)}
            </ul>
            {policies.length > shown.length && <Button variant="ghost" size="sm" className="labels-show-more" onClick={() => setShowAll(true)}>Show {policies.length - shown.length} more</Button>}
          </>}
    {narrow && actions}
  </section>
}

function LabelPolicy({ policy, labelName, colorOf, narrow, onRemove, removing }: { policy: Policy; labelName: string; colorOf: Props['colorOf']; narrow: boolean; onRemove?: () => void; removing: boolean }) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const lifecycle = getPolicyLifecycle(policy)
  const others = policy.labels.filter((label) => label !== labelName)
  const pills = narrow ? 1 : 2
  const edited = formatEditedDate(policy.updatedAt)

  return <li className="labels-policy">
    <PolicyStatusMark status={lifecycle} />
    <div>
      <Link className="labels-policy-title" to={withWorkspaceId(`/policies/${policy.id}`, workspaceId)}>{formatPolicyDisplayName(policy.name)}</Link>
      <p className="labels-policy-facts">
        <span>{getLifecycleEntryLabel(policy, lifecycle)}</span>
        <SeverityWord severity={policySeverity(policy)} suffix=" severity" />
        {!narrow && <span>{edited.charAt(0).toUpperCase() + edited.slice(1)}</span>}
        {others.slice(0, pills).map((label) => <span key={label} className="library-label" title={label}><LabelDot name={label} color={colorOf(label)} /><span>{label}</span></span>)}
        {others.length > pills && <span title={others.slice(pills).join(', ')}>+{others.length - pills}<span className="sr-only"> more labels: {others.slice(pills).join(', ')}</span></span>}
      </p>
    </div>
    {onRemove && <button type="button" className="labels-policy-remove" title="Remove the label" aria-label={`Remove the label from ${formatPolicyDisplayName(policy.name)}`} disabled={removing} onClick={onRemove}><X aria-hidden="true" /></button>}
  </li>
}
