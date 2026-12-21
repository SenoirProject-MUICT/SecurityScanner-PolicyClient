import { useEffect, useState } from 'react'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { scannerService, type ScannerConnectionResult, type ScannerRepository, type ScannerSettingsPatch } from './index'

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

/** Statuses for a whole list, read side by side. A failed one is simply missing, so a row never blocks the list. */
export function useScannerStatuses(repositories: ScannerRepository[]) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const results = useQueries({
    queries: repositories.map((repository) => ({ queryKey: keys.status(workspaceId, repository.id), queryFn: () => scannerService.getStatus(workspaceId, repository), enabled: Boolean(workspaceId), retry: false, staleTime: 30_000 })),
  })
  return new Map(repositories.map((repository, index) => [repository.id, results[index]?.data ?? null]))
}

export function useScannerSettings(repository: ScannerRepository, enabled: boolean) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({ queryKey: keys.settings(workspaceId, repository.id), queryFn: () => scannerService.getSettings(workspaceId, repository), enabled: enabled && Boolean(workspaceId), retry: false })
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

/** Runs Test connection and keeps the latest result. The cooldown comes from the result's own time, or from a 429's Retry-After. */
export function useTestConnection(repository: ScannerRepository) {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const [wait, setWait] = useState<{ until: number; now: number } | null>(null)
  const result = useQuery<ScannerConnectionResult | null>({ queryKey: keys.connection(workspaceId, repository.id), queryFn: () => null, enabled: false, staleTime: Infinity, initialData: null })
  const mutation = useMutation({
    mutationFn: () => scannerService.testConnection(workspaceId, repository),
    onSuccess: (data) => {
      queryClient.setQueryData(keys.connection(workspaceId, repository.id), data)
      setWait({ until: Date.parse(data.checked_at) + TEST_COOLDOWN_SECONDS * 1000, now: Date.now() })
    },
    onError: (error) => {
      const seconds = (error as { retryAfterSeconds?: number }).retryAfterSeconds
      if (seconds) setWait({ until: Date.now() + seconds * 1000, now: Date.now() })
    },
  })
  const until = wait?.until ?? null
  useEffect(() => {
    if (until === null) return
    const timer = window.setInterval(() => {
      const now = Date.now()
      setWait({ until, now })
      if (now >= until) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [until])
  const retryAfter = wait ? Math.max(0, Math.ceil((wait.until - wait.now) / 1000)) : 0
  return { result: result.data, test: mutation.mutate, isTesting: mutation.isPending, error: message(mutation.error), retryAfter }
}
