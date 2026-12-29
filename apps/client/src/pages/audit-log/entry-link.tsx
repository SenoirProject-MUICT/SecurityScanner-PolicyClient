import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useApiKeys } from '@/libs/api-keys/hooks'
import type { AuditEntry } from '@/libs/audit-log/types'
import { useLabelLibrary } from '@/libs/labels/hooks'
import { listPolicies } from '@/libs/policies'
import { policyQueryKeys } from '@/libs/policies/query-keys'
import { useRepositoryConnections, useReviewRequest } from '@/libs/repositories/hooks'
import { getScanReview, scanReviewKeys } from '@/libs/scan-reviews/hooks'
import { useWorkspaceMembers, useWorkspaceRole } from '@/libs/workspaces/hooks'
import { withWorkspaceId } from '@/libs/workspaces/navigation'
import { canAccessTrainingData, canViewWorkspaceSettings } from '@/libs/workspaces/permissions'
import { useWorkspaceStore } from '@/stores/workspace-store'
import './audit-log.css'

/**
 * "Open …" for an open entry: only when the thing still exists and this person may open it. Each kind asks for
 * its own list, so nothing is fetched until an entry of that kind is opened.
 */
export function EntryLink({ entry }: { entry: AuditEntry }) {
  const family = entry.action.split('.')[0]
  const id = entry.target.id
  if (entry.action === 'training.retention_changed') return <RetentionLink />
  if (!id) return null
  if (family === 'policy') return <PolicyLink id={id} />
  if (family === 'label') return <LabelLink name={entry.target.label} />
  if (family === 'member') return <MemberLink id={id} />
  if (family === 'api_key') return <ApiKeyLink id={id} />
  if (family === 'pull_request') return <PullRequestLink id={id} />
  if (family === 'review') return <ReviewLink id={id} />
  if (family === 'scanner' || entry.action === 'github.repository_linked') return <RepositoryLink id={id} name={entry.target.label} />
  return null
}

function Open({ to, children }: { to: string; children: string }) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  return <Link className="audit-link" to={withWorkspaceId(to, workspaceId)}>{children}</Link>
}

function PolicyLink({ id }: { id: string }) {
  const { t } = useTranslation('settings')
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { data: exists } = useQuery({ queryKey: policyQueryKeys.list(workspaceId), queryFn: () => listPolicies(workspaceId), select: (policies) => policies.some((policy) => policy.id === id) })
  return exists ? <Open to={`/policies/${encodeURIComponent(id)}`}>{t('auditLog.entryLinks.openPolicy')}</Open> : null
}

function LabelLink({ name }: { name: string }) {
  const { t } = useTranslation('settings')
  const { data: exists } = useLabelLibrary((labels) => labels.some((label) => label.name === name))
  return exists ? <Open to={`/labels?label=${encodeURIComponent(name)}`}>{t('auditLog.entryLinks.openLabel')}</Open> : null
}

function MemberLink({ id }: { id: string }) {
  const { t } = useTranslation('settings')
  const { role } = useWorkspaceRole()
  const { members } = useWorkspaceMembers()
  return canViewWorkspaceSettings(role) && members.some((member) => member.id === id) ? <Open to="/workspace-management?section=members">{t('auditLog.entryLinks.openMembers')}</Open> : null
}

function ApiKeyLink({ id }: { id: string }) {
  const { t } = useTranslation('settings')
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { keys } = useApiKeys(workspaceId, { enabled: true })
  return keys.some((key) => key.id === id) ? <Open to="/api-keys">{t('auditLog.entryLinks.openApiKeys')}</Open> : null
}

function PullRequestLink({ id }: { id: string }) {
  const { t } = useTranslation('settings')
  const { request } = useReviewRequest(id)
  return request ? <Open to={`/repositories/${encodeURIComponent(request.repositoryId)}/${encodeURIComponent(request.id)}`}>{t('auditLog.entryLinks.openPullRequest')}</Open> : null
}

function ReviewLink({ id }: { id: string }) {
  const { t } = useTranslation('settings')
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const { data } = useQuery({ queryKey: scanReviewKeys.detail(workspaceId, id), queryFn: () => getScanReview(workspaceId, id), retry: false })
  return data ? <Open to={`/security-reviews/${encodeURIComponent(id)}`}>{t('auditLog.entryLinks.openReview')}</Open> : null
}

function RepositoryLink({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation('settings')
  const { connections } = useRepositoryConnections()
  // An unlinked repository has no page: it says the repository is not available.
  const found = connections.flatMap((connection) => connection.repositories).find((repository) => repository.isLinked && (repository.id === id || repository.fullName === name))
  return found ? <Open to={`/repositories/${encodeURIComponent(found.id)}`}>{t('auditLog.entryLinks.openRepository')}</Open> : null
}

function RetentionLink() {
  const { t } = useTranslation('settings')
  const { role } = useWorkspaceRole()
  return canAccessTrainingData(role) ? <Open to="/workspace-management?section=training-data">{t('auditLog.entryLinks.openRetention')}</Open> : null
}
