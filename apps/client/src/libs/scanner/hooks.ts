import { useEffect, useState } from 'react'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { scannerService, type RepositoryScannerStatus, type ScannerConnectionResult, type ScannerRepository, type ScannerSettingsPatch } from './index'

/** The server lets one probe run per repository every 60 seconds. */
export const TEST_COOLDOWN_SECONDS = 60

const keys = {
  status: (workspaceId: string, repositoryId: string) => ['scanner', workspaceId, repositoryId, 'status'] as const,
  settings: (workspaceId: string, repositoryId: string) => ['scanner', workspaceId, repositoryId, 'settings'] as const,
  connection: (workspaceId: string, repositoryId: string) => ['scanner', workspaceId, repositoryId, 'connection'] as const,
}

function message(error: unknown) { return error instanceof Error ? error.message : '' }

export function useScannerStatus(repository: ScannerRepository) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({ queryKey: keys.status(workspaceId, repository.id), queryFn: () => scannerService.getStatus(workspaceId, repository), enabled: Boolean(workspaceId), retry: false })
  return { status: query.data ?? null, isLoading: query.isPending, error: message(query.error), refetch: query.refetch }
}

/** A row's scanner: the answer, or why there is none yet. */
export type ScannerRowState = RepositoryScannerStatus | 'checking' | 'failed'

/** Statuses for a whole list, read side by side, so a slow or failed one never blocks the list. */
export function useScannerStatuses(repositories: ScannerRepository[]) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const results = useQueries({
    queries: repositories.map((repository) => ({ queryKey: keys.status(workspaceId, repository.id), queryFn: () => scannerService.getStatus(workspaceId, repository), enabled: Boolean(workspaceId), retry: false, staleTime: 30_000 })),
  })
  return new Map(repositories.map((repository, index): [string, ScannerRowState] => [repository.id, results[index]?.isError ? 'failed' : results[index]?.data ?? 'checking']))
}

export function useScannerSettings(repository: ScannerRepository, enabled: boolean) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({ queryKey: keys.settings(workspaceId, repository.id), queryFn: () => scannerService.getSettings(workspaceId, repository), enabled: enabled && Boolean(workspaceId), retry: false, staleTime: 0 })
  return { settings: query.data ?? null, isLoading: query.isPending && query.fetchStatus !== 'idle', error: message(query.error), refetch: query.refetch }
}

export function useUpdateScannerSettings(repository: ScannerRepository) {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const mutation = useMutation({
    mutationFn: (patch: ScannerSettingsPatch) => scannerService.updateSettings(workspaceId, repository, patch),
    onSuccess: (settings) => {
      queryClient.setQueryData(keys.settings(workspaceId, repository.id), settings)
      // Detection depends on the overrides, so the status is read again.
      void queryClient.invalidateQueries({ queryKey: keys.status(workspaceId, repository.id) })
    },
  })
  return { save: mutation.mutateAsync, isSaving: mutation.isPending, error: message(mutation.error), reset: mutation.reset }
}

type StoredProbe = { result: ScannerConnectionResult | null; until: number }

/**
 * Runs Test connection and keeps the latest result with its cooldown deadline, per repository, so leaving the tab
 * does not lose it. The deadline is the server's Retry-After when it sent one, else 60 s after the result.
 */
export function useTestConnection(repository: ScannerRepository) {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const queryKey = keys.connection(workspaceId, repository.id)
  const stored = useQuery<StoredProbe | null>({ queryKey, queryFn: () => null, enabled: false, staleTime: Infinity, initialData: null })
  const [now, setNow] = useState(() => Date.now())
  const mutation = useMutation({
    mutationFn: () => scannerService.testConnection(workspaceId, repository),
    onSuccess: (data) => {
      const until = data.retry_after ? Date.now() + data.retry_after * 1000 : Date.parse(data.checked_at) + TEST_COOLDOWN_SECONDS * 1000
      queryClient.setQueryData<StoredProbe>(queryKey, { result: data, until })
      setNow(Date.now())
    },
    onError: (error) => {
      const seconds = (error as { retryAfterSeconds?: number }).retryAfterSeconds
      if (!seconds) return
      queryClient.setQueryData<StoredProbe>(queryKey, { result: stored.data?.result ?? null, until: Date.now() + seconds * 1000 })
      setNow(Date.now())
    },
  })
  const until = stored.data?.until ?? null
  useEffect(() => {
    if (until === null) return
    const timer = window.setInterval(() => {
      setNow(Date.now())
      if (Date.now() >= until) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [until])
  const retryAfter = until === null ? 0 : Math.max(0, Math.ceil((until - now) / 1000))
  return { result: stored.data?.result ?? null, test: mutation.mutate, isTesting: mutation.isPending, error: message(mutation.error), retryAfter }
}

/** Whether the repository's scanner workflow cannot read a decision. False while unknown. */
export function useOutdatedWorkflow(repository: ScannerRepository | null) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({ queryKey: keys.status(workspaceId, repository?.id ?? ''), queryFn: () => scannerService.getStatus(workspaceId, repository!), enabled: Boolean(workspaceId && repository), retry: false, staleTime: 30_000 })
  return Boolean(query.data?.workflow_outdated)
}
