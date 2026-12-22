import { useEffect, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { scannerSetupService, type SetupChoices, type SetupRepository } from './index'

const keys = {
  versions: () => ['scanner-setup', 'versions'] as const,
  current: (workspaceId: string, repositoryId: string) => ['scanner-setup', workspaceId, repositoryId, 'current'] as const,
  suggestions: (workspaceId: string, repositoryId: string) => ['scanner-setup', workspaceId, repositoryId, 'suggestions'] as const,
  preview: (workspaceId: string, repositoryId: string, choices: SetupChoices) => ['scanner-setup', workspaceId, repositoryId, 'preview', choices] as const,
}

function message(error: unknown) { return error instanceof Error ? error.message : '' }

export function useScannerVersions() {
  const query = useQuery({ queryKey: keys.versions(), queryFn: () => scannerSetupService.listVersions(), retry: false })
  return { versions: query.data ?? [], isLoading: query.isPending, error: message(query.error), refetch: query.refetch }
}

/** The setup pull request that is open for this repository, if any. */
export function useSetupPullRequest(repository: SetupRepository, enabled = true) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({ queryKey: keys.current(workspaceId, repository.id), queryFn: () => scannerSetupService.getCurrent(workspaceId, repository), enabled: enabled && Boolean(workspaceId), retry: false })
  return { pullRequest: query.data ?? null, isLoading: query.isPending && query.fetchStatus !== 'idle', error: message(query.error), refetch: query.refetch }
}

export function useSetupSuggestions(repository: SetupRepository) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const query = useQuery({ queryKey: keys.suggestions(workspaceId, repository.id), queryFn: () => scannerSetupService.getSuggestions(workspaceId, repository), enabled: Boolean(workspaceId), retry: false, staleTime: 0 })
  return { suggestions: query.data ?? null, isLoading: query.isPending, error: message(query.error), refetch: query.refetch }
}

/** Waits for typing to pause, so the preview is asked for once per edit, not once per key. */
function useSettled<T>(value: T, delayMs: number) {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), delayMs)
    return () => window.clearTimeout(timer)
  }, [value, delayMs])
  return settled
}

/** The two files for these choices. While new choices load, the previous files stay on screen. */
export function useSetupPreview(repository: SetupRepository, choices: SetupChoices, enabled: boolean) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const settled = useSettled(choices, 300)
  const query = useQuery({
    queryKey: keys.preview(workspaceId, repository.id, settled),
    queryFn: () => scannerSetupService.preview(workspaceId, repository, settled),
    enabled: enabled && Boolean(workspaceId), retry: false, placeholderData: keepPreviousData,
  })
  return { preview: query.data ?? null, isLoading: query.isPending && query.fetchStatus !== 'idle', isUpdating: query.isPlaceholderData || settled !== choices, error: message(query.error), failure: query.error, refetch: query.refetch }
}

export function useOpenSetupPullRequest(repository: SetupRepository) {
  const queryClient = useQueryClient()
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const mutation = useMutation({
    mutationFn: (choices: SetupChoices) => scannerSetupService.open(workspaceId, repository, choices),
    onSuccess: (pullRequest) => {
      queryClient.setQueryData(keys.current(workspaceId, repository.id), pullRequest)
      // The repository's scanner status now reports a setup pull request.
      void queryClient.invalidateQueries({ queryKey: ['scanner', workspaceId, repository.id] })
    },
  })
  return { open: mutation.mutateAsync, isOpening: mutation.isPending, error: mutation.error, reset: mutation.reset }
}
