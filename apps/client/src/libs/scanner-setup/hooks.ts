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

/** Waits for typing to pause, so the preview is asked for once per edit, not once per key. Compared by value. */
function useSettledKey(key: string, delayMs: number) {
  const [settled, setSettled] = useState(key)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(key), delayMs)
    return () => window.clearTimeout(timer)
  }, [key, delayMs])
  return settled
}

/** How long a preview may take before the person is offered another try. */
const PREVIEW_DEADLINE_MS = 30_000

function withDeadline<T>(request: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('The preview is taking too long. GitHub may be slow right now.')), PREVIEW_DEADLINE_MS)
    request.then(resolve, reject).finally(() => window.clearTimeout(timer))
  })
}

/** The two files for these choices. While new choices load, the previous files stay on screen. */
export function useSetupPreview(repository: SetupRepository, choices: SetupChoices, enabled: boolean) {
  const workspaceId = useWorkspaceStore((state) => state.selectedWorkspaceId)
  const key = JSON.stringify(choices)
  const settledKey = useSettledKey(key, 300)
  const settled = JSON.parse(settledKey) as SetupChoices
  const query = useQuery({
    queryKey: keys.preview(workspaceId, repository.id, settled),
    queryFn: () => withDeadline(scannerSetupService.preview(workspaceId, repository, settled)),
    // `enabled` describes the current choices, so it applies only once they have settled into the request.
    enabled: enabled && settledKey === key && Boolean(workspaceId), retry: false, placeholderData: keepPreviousData,
    // Offline, the default pauses the request before the deadline starts; let it run and fail instead.
    networkMode: 'always',
  })
  return { preview: query.data ?? null, isLoading: query.isPending && query.fetchStatus !== 'idle', isUpdating: query.isPlaceholderData || settledKey !== key, error: message(query.error), failure: query.error, refetch: query.refetch }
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
