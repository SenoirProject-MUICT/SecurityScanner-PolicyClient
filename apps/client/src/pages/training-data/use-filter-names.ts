import { useQuery } from '@tanstack/react-query'
import { trainingApi, trainingKey, type TrainingSample } from '@/libs/training-data/api'
import { listRepositoryConnections } from '@/libs/repositories'
import { repositoryQueryKeys } from '@/libs/repositories/query-keys'
import { listWorkspaceMembers } from '@/libs/workspaces'
import { workspaceQueryKeys } from '@/libs/workspaces/query-keys'
import { useAuth } from '@/stores/auth-store'
import { humanize, type FilterNames } from './format'

export function useFilterNames(workspaceId: string, samples: TrainingSample[]) {
  const { user } = useAuth()
  const risk = useQuery({
    queryKey: [...trainingKey(workspaceId, user?.id ?? ''), 'risk-types'],
    queryFn: ({ signal }) => trainingApi.risks(workspaceId, signal),
    staleTime: 30_000,
  })
  const repos = useQuery({
    queryKey: repositoryQueryKeys.connections(workspaceId),
    queryFn: () => listRepositoryConnections(workspaceId),
  })
  const members = useQuery({
    queryKey: workspaceQueryKeys.members(workspaceId),
    queryFn: () => listWorkspaceMembers(workspaceId),
  })
  const names: FilterNames = { risk: new Map(), repository: new Map(), reviewer: new Map() }
  for (const connection of repos.data ?? []) {
    for (const repo of connection.repositories) names.repository.set(repo.id, repo.fullName)
  }
  for (const member of members.data?.members ?? []) {
    if (member.userId) names.reviewer.set(member.userId, member.name || member.email)
  }
  for (const type of risk.data?.types ?? []) names.risk.set(type.key, type.name)
  for (const sample of samples) {
    names.repository.set(sample.repository_id, sample.repository_full_name)
    if (sample.reviewer_id && sample.reviewer_name) names.reviewer.set(sample.reviewer_id, sample.reviewer_name)
    for (const key of sample.risk_type_keys) if (!names.risk.has(key)) names.risk.set(key, humanize(key))
  }
  return { names, optionsFailed: risk.isError || repos.isError || members.isError }
}
