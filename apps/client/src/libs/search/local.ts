import type { QueryClient } from '@tanstack/react-query'
import { helpTopics } from 'virtual:help-pages'
import { getVisibleSections } from '@/components/settings-overlay/sections'
import { formatPolicyDisplayName } from '@/libs/policies/display-name'
import { getShortStatusWord } from '@/libs/policies/library'
import { policyQueryKeys } from '@/libs/policies/query-keys'
import { getPolicyLifecycle } from '@/libs/policies/status'
import type { Policy } from '@/libs/policies/types'
import { repositoryQueryKeys } from '@/libs/repositories/query-keys'
import type { RepositoryConnection } from '@/libs/repositories/types'
import { roleLabels } from '@/libs/workspaces/permissions'
import { workspaceQueryKeys } from '@/libs/workspaces/query-keys'
import type { WorkspaceMember } from '@/libs/workspaces/types'
import { formatWaitingLabel } from './query'
import { canOpenSearchItem } from './match'
import type {
  LocalSearchCandidate,
  PullRequestSearchResult,
  SearchItem,
  SearchPermissionContext,
  SearchStatusTone,
  SecurityReviewSearchResult,
} from './types'

const WORKSPACE_PAGES: LocalSearchCandidate[] = [
  { id: 'page:overview', group: 'pages', title: 'Overview', subtitle: '', keywords: 'home dashboard', to: '/', icon: 'overview' },
  { id: 'page:policies', group: 'pages', title: 'Policies', subtitle: '', keywords: 'library rules', to: '/policies', icon: 'page' },
  { id: 'page:labels', group: 'pages', title: 'Labels', subtitle: '', keywords: 'tags categories', to: '/labels', icon: 'page' },
  { id: 'page:assistant', group: 'pages', title: 'Draft with AI', subtitle: '', keywords: 'assistant generate policy', to: '/assistant', icon: 'page', requiredPermission: 'draftWithAi' },
  { id: 'page:repositories', group: 'pages', title: 'Repository', subtitle: '', keywords: 'github repositories pull requests', to: '/repositories', icon: 'repository' },
  { id: 'page:security-reviews', group: 'pages', title: 'Security reviews', subtitle: '', keywords: 'queue reviews scan', to: '/security-reviews', icon: 'review', requiredPermission: 'reviewScans' },
  { id: 'page:risk-types', group: 'pages', title: 'Risk types', subtitle: 'Security reviews', keywords: 'categories severity', to: '/security-reviews/risk-types', icon: 'review', requiredPermission: 'reviewScans' },
  { id: 'page:training-data', group: 'pages', title: 'Training data', subtitle: '', keywords: 'samples downloads', to: '/training-data', icon: 'page', requiredPermission: 'accessTrainingData' },
  { id: 'page:api-keys', group: 'pages', title: 'API keys', subtitle: '', keywords: 'scanner token key', to: '/api-keys', icon: 'settings', requiredPermission: 'manageApiKeys' },
  { id: 'page:audit-log', group: 'pages', title: 'Audit log', subtitle: '', keywords: 'history changes who', to: '/audit-log', icon: 'page', requiredPermission: 'readAuditLog' },
  { id: 'page:notifications', group: 'pages', title: 'Notifications', subtitle: '', keywords: 'alerts updates', to: '/notifications', icon: 'page' },
]

const WORKSPACE_SETTING_PAGES: LocalSearchCandidate[] = [
  { id: 'ws-setting:general', group: 'pages', title: 'General', subtitle: 'Workspace settings', keywords: 'workspace name banner', to: '/workspace-management?section=general', icon: 'settings', requiredPermission: 'workspaceSettings' },
  { id: 'ws-setting:members', group: 'pages', title: 'Members', subtitle: 'Workspace settings', keywords: 'people invite join code roles', to: '/workspace-management?section=members', icon: 'settings', requiredPermission: 'manageMembers' },
  { id: 'ws-setting:policy-review', group: 'pages', title: 'Approvals', subtitle: 'Workspace settings', keywords: 'review policy safe approval', to: '/workspace-management?section=policy-review', icon: 'settings', requiredPermission: 'workspaceSettings' },
  { id: 'ws-setting:integrations', group: 'pages', title: 'Integrations', subtitle: 'Workspace settings', keywords: 'github connect app', to: '/workspace-management?section=integrations', icon: 'settings', requiredPermission: 'workspaceSettings' },
  { id: 'ws-setting:notifications', group: 'pages', title: 'Notifications', subtitle: 'Workspace settings', keywords: 'workspace alerts rules', to: '/workspace-management?section=notifications', icon: 'settings', requiredPermission: 'workspaceSettings' },
  { id: 'ws-setting:training-data', group: 'pages', title: 'Training data retention', subtitle: 'Workspace settings', keywords: 'retention delete history', to: '/workspace-management?section=training-data', icon: 'settings', requiredPermission: 'accessTrainingData' },
  { id: 'ws-setting:danger', group: 'pages', title: 'Danger zone', subtitle: 'Workspace settings', keywords: 'delete workspace transfer ownership', to: '/workspace-management?section=danger', icon: 'settings', requiredPermission: 'workspaceSettings' },
]

function settingsPermission(section: { visibility?: string }): LocalSearchCandidate['requiredPermission'] {
  if (section.visibility === 'platform-owner') return 'platformOwner'
  if (section.visibility === 'ownership-offer') return 'ownershipOffer'
  return undefined
}

function buildSettingsCandidates(permissions: SearchPermissionContext): LocalSearchCandidate[] {
  const sections = getVisibleSections({
    isPlatformOwner: permissions.isPlatformOwner,
    hasOwnershipOffer: permissions.hasOwnershipOffer,
  })
  const items: LocalSearchCandidate[] = []
  for (const section of sections) {
    const groupLabel = section.group === 'You' ? 'Your settings' : section.group === 'Administration' ? 'Administration' : 'Zentra settings'
    const requiredPermission = settingsPermission(section)
    items.push({
      id: `setting:${section.id}`,
      group: 'pages',
      title: section.label,
      subtitle: groupLabel,
      keywords: `${section.keywords.join(' ')} ${section.description}`,
      to: `?settings=${section.id}`,
      icon: 'settings',
      ...(requiredPermission ? { requiredPermission } : {}),
    })
    for (const row of section.rows) {
      if (row.label.toLowerCase() === section.label.toLowerCase()) continue
      items.push({
        id: `setting:${section.id}:${row.rowId}`,
        group: 'pages',
        title: row.label,
        subtitle: groupLabel,
        keywords: `${section.label} ${row.keywords.join(' ')}`,
        to: `?settings=${section.id}`,
        icon: 'settings',
        ...(requiredPermission ? { requiredPermission } : {}),
      })
    }
  }
  return items
}

function buildHelpCandidates(): LocalSearchCandidate[] {
  const items: LocalSearchCandidate[] = []
  for (const topic of helpTopics) {
    for (const page of topic.pages) {
      items.push({
        id: `help:${page.route}`,
        group: 'help',
        title: page.title,
        subtitle: topic.name,
        keywords: `${topic.name} ${page.menu} ${page.intro}`,
        to: page.route,
        icon: 'help',
      })
    }
  }
  return items
}

function policyStatusTone(lifecycle: ReturnType<typeof getPolicyLifecycle>): SearchStatusTone {
  switch (lifecycle) {
    case 'active': return 'ok'
    case 'pending': return 'warn'
    case 'rejected': return 'bad'
    default: return 'muted'
  }
}

/**
 * Uses already-loaded query data when supplied (or falls back to the browser cache) plus
 * static pages, permission-filtered settings, and help entries.
 */
export function buildLocalSearchCandidates(
  queryClient: QueryClient,
  workspaceId: string,
  permissions: SearchPermissionContext,
  data?: {
    policies?: Policy[]
    connections?: RepositoryConnection[]
    members?: WorkspaceMember[]
  },
): LocalSearchCandidate[] {
  const candidates: LocalSearchCandidate[] = []

  const policies = data?.policies ?? queryClient.getQueryData<Policy[]>(policyQueryKeys.list(workspaceId)) ?? []
  const now = new Date()
  for (const policy of policies) {
    const lifecycle = getPolicyLifecycle(policy, now)
    const labelLine = policy.labels.join(' · ')
    candidates.push({
      id: `policy:${policy.id}`,
      group: 'policies',
      title: formatPolicyDisplayName(policy.name),
      subtitle: '',
      keywords: `${policy.name} ${policy.description} ${labelLine} ${policy.createdBy}`,
      matchDetails: [labelLine, policy.description, policy.createdBy].filter(Boolean),
      to: `/policies/${encodeURIComponent(policy.id)}`,
      icon: 'policy',
      policyLifecycle: lifecycle,
      statusLabel: getShortStatusWord(policy, lifecycle, now),
      statusTone: policyStatusTone(lifecycle),
    })
  }

  const connections = data?.connections ?? queryClient.getQueryData<RepositoryConnection[]>(repositoryQueryKeys.connections(workspaceId)) ?? []
  for (const connection of connections) {
    for (const repo of connection.repositories) {
      if (!repo.isLinked) continue
      const statusLabel = repo.syncError || repo.syncStatus === 'failed'
        ? 'Needs attention'
        : repo.syncStatus === 'syncing'
          ? 'Syncing'
          : undefined
      const statusTone: SearchStatusTone | undefined = repo.syncError || repo.syncStatus === 'failed'
        ? 'warn'
        : repo.syncStatus === 'syncing'
          ? 'muted'
          : undefined
      candidates.push({
        id: `repo:${repo.id}`,
        group: 'repositories',
        title: repo.name,
        subtitle: repo.owner,
        keywords: `${repo.fullName} ${repo.description ?? ''}`,
        to: `/repositories/${encodeURIComponent(repo.id)}`,
        icon: 'repository',
        ...(statusLabel ? { statusLabel, statusTone } : {}),
      })
    }
  }

  if (canOpenSearchItem({ group: 'members', requiredPermission: 'manageMembers' }, permissions)) {
    const members = data?.members ?? queryClient.getQueryData<{ members: WorkspaceMember[] }>(workspaceQueryKeys.members(workspaceId))?.members ?? []
    for (const member of members) {
      if (member.status !== 'active') continue
      const roleLabel = roleLabels[member.role]
      candidates.push({
        id: `member:${member.id}`,
        group: 'members',
        title: member.name || 'Member',
        subtitle: roleLabel,
        keywords: `member people ${roleLabel}`,
        to: '/workspace-management?section=members',
        icon: 'member',
        requiredPermission: 'manageMembers',
      })
    }
  }

  for (const page of [...WORKSPACE_PAGES, ...WORKSPACE_SETTING_PAGES, ...buildSettingsCandidates(permissions)]) {
    if (canOpenSearchItem(page, permissions)) candidates.push(page)
  }

  candidates.push(...buildHelpCandidates())
  return candidates
}

export function mapPullRequestResult(pr: PullRequestSearchResult): SearchItem {
  const icon: SearchItem['icon'] = pr.state === 'merged'
    ? 'pullRequestMerged'
    : pr.state === 'closed'
      ? 'pullRequestClosed'
      : 'pullRequest'
  const statusLabel = pr.is_draft && pr.state === 'open'
    ? 'Draft'
    : pr.state === 'merged'
      ? 'Merged'
      : pr.state === 'closed'
        ? 'Closed'
        : 'Open'
  const statusTone: SearchStatusTone = pr.is_draft && pr.state === 'open'
    ? 'muted'
    : pr.state === 'merged'
      ? 'merged'
      : pr.state === 'closed'
        ? 'closed'
        : 'open'

  return {
    id: `pr:${pr.id}`,
    group: 'pullRequests',
    title: pr.title,
    subtitle: `${pr.repository_full_name} #${pr.number}`,
    to: `/repositories/${encodeURIComponent(pr.repository_id)}/${encodeURIComponent(pr.id)}`,
    icon,
    statusLabel,
    statusTone,
  }
}

export function mapReviewResult(review: SecurityReviewSearchResult): SearchItem {
  const subtitle = review.pr_number !== null
    ? `${review.repository_full_name} #${review.pr_number}`
    : review.repository_full_name
  const statusLabel = review.status === 'superseded'
    ? 'Replaced'
    : review.status === 'completed'
      ? review.decision === 'safe'
        ? 'Decided, safe'
        : review.decision === 'risky'
          ? 'Decided, risky'
          : 'Decided'
      : formatWaitingLabel(review.created_at)
  const statusTone: SearchStatusTone = review.status === 'completed'
    ? review.decision === 'safe'
      ? 'ok'
      : review.decision === 'risky'
        ? 'bad'
        : 'muted'
    : review.status === 'superseded'
      ? 'muted'
      : 'warn'

  return {
    id: `review:${review.id}`,
    group: 'reviews',
    title: review.title || (review.pr_number !== null ? `Pull request #${review.pr_number}` : 'Security review'),
    subtitle: review.repository_disconnected_at ? `${subtitle} · Read-only` : subtitle,
    to: `/security-reviews/${encodeURIComponent(review.id)}`,
    icon: 'review',
    statusLabel,
    statusTone,
    requiredPermission: 'reviewScans',
  }
}
