import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/libs/api/client'
import { getPlatformUpdate } from '@/libs/platform/api'
import { platformQueryKeys, useCancelPlatformUpdate } from '@/libs/platform/hooks'
import type { PlatformUpdateInfo } from '@/libs/platform/types'
import { getUpdateProgress, type UpdateProgress } from '@/libs/updates/api'
import { useUpdateInfo } from '@/libs/updates/hooks'
import { useAuth } from '@/stores/auth-store'
import { useUpdateStore } from '@/stores/update-store'
import { isUpdateCardHidden, parseUpdateHide, remindAboutUpdateTomorrow, serializeUpdateHide, skipUpdate } from './snooze'
import { updateHideKey, useStoredString, writeStored } from './storage'
import { useNow } from './use-now'

export type UpdateCardKind = 'available' | 'blocked' | 'running' | 'failed' | 'rollback'

const POLL_MS = 2000
const WAITING_SILENT_MS = 60_000

/**
 * The new-version card's state. Only the platform owner has update info at all, so everyone else
 * gets `kind: null`. A running or failed update can never be hidden; the owner has to see it.
 */
export function useUpdateCard() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const { info } = useUpdateInfo()
  const cancelMutation = useCancelPlatformUpdate()
  const stopWatching = useUpdateStore((state) => state.stopWatching)
  const hideKey = user ? updateHideKey(user.id) : undefined
  const hide = parseUpdateHide(useStoredString(hideKey))
  const now = useNow(hide?.until ?? undefined)
  const latest = info?.latest ?? null
  const job = info?.job ?? null
  const jobState = job?.state

  // `pending` and `waiting` are jobs the helper has not started yet; already this owner's update.
  const summaryRunning = jobState === 'waiting' || jobState === 'pending' || jobState === 'running' || jobState === 'restarting'
  const shouldFetchFailedDetail = jobState === 'failed' && info?.installKind === 'server'
  const progress = useQuery<UpdateProgress>({
    queryKey: ['update-progress', job?.token],
    queryFn: async () => {
      const token = job!.token
      try {
        return await getUpdateProgress(token)
      } catch (error) {
        if (info?.installKind === 'server' && error instanceof ApiError && error.status === 404) {
          try {
            const summary = await getPlatformUpdate()
            queryClient.setQueryData(platformQueryKeys.update(), summary)
            if (!summary.job || summary.job.token !== token) {
              stopWatching()
            }
          } catch {
            // Transient outage while reconciling: let refetchInterval retry.
          }
        }
        throw error
      }
    },
    enabled: (summaryRunning || shouldFetchFailedDetail) && Boolean(job),
    refetchInterval: (query) => {
      if (!summaryRunning) return false
      return query.state.data?.state === 'failed' || query.state.data?.state === 'rollback-failed' || query.state.data?.state === 'succeeded' ? false : POLL_MS
    },
    // Until the helper writes its status file the progress endpoint has nothing to say; keep asking.
    retry: false,
  })
  // The platform summary is cached for hours, so a job that ends while the tab is open is read from its own progress.
  const polled = progress.data?.state
  const ended = polled === 'failed' || polled === 'rollback-failed' || polled === 'succeeded'
  useEffect(() => {
    if (ended && summaryRunning) void queryClient.invalidateQueries({ queryKey: platformQueryKeys.update() })
  }, [ended, summaryRunning, queryClient])
  const effectiveState = polled === 'failed' || polled === 'rollback-failed' || polled === 'restarting' || polled === 'running' || polled === 'waiting'
    ? polled
    : jobState
  const isServerInstall = (info?.installKind ?? progress.data?.installKind) === 'server'
  const isWaiting = Boolean(job) && effectiveState === 'waiting'

  const [silentWaitKey, setSilentWaitKey] = useState<string | null>(null)
  const [waitResetTick, setWaitResetTick] = useState(0)
  const [cancelErrorState, setCancelErrorState] = useState<{ key: string; message: string } | null>(null)
  const waitKey = job ? `${job.token}:${waitResetTick}` : null
  const waitingSilent = Boolean(isWaiting && isServerInstall && waitKey && silentWaitKey === waitKey)
  const cancelError = waitKey && cancelErrorState?.key === waitKey ? cancelErrorState.message : null

  useEffect(() => {
    if (!isWaiting || !isServerInstall || !waitKey) return
    const timer = window.setTimeout(() => setSilentWaitKey(waitKey), WAITING_SILENT_MS)
    return () => window.clearTimeout(timer)
  }, [isWaiting, isServerInstall, waitKey])

  const kind: UpdateCardKind | null = !info ? null
    : effectiveState === 'rollback-failed' ? 'rollback'
    : effectiveState === 'failed' ? 'failed'
    : effectiveState === 'waiting' || effectiveState === 'pending' || effectiveState === 'running' || effectiveState === 'restarting' ? 'running'
    : info.updateAvailable && latest ? (info.canUpdate ? 'available' : 'blocked')
    : null
  const hidden = (kind === 'available' || kind === 'blocked') && latest ? isUpdateCardHidden(hide, latest.version, now) : false

  return {
    info,
    isServerInstall,
    /** The job's state as polled, falling back to the platform summary's. */
    jobState: effectiveState,
    waitingSilent,
    cancelling: cancelMutation.isPending,
    cancelError,
    kind: hidden ? null : kind,
    /** Hidden by choice, though it would otherwise show. */
    hidden,
    version: latest?.version ?? job?.to.replace(/^v/, '') ?? '',
    current: info?.currentVersion ?? '',
    needsDatabase: Boolean(info?.releases.some((release) => release.hasMigrations)),
    breaking: Boolean(info?.releases.some((release) => release.breaking)),
    progress: progress.data,
    keepWaiting: () => { setSilentWaitKey(null); setCancelErrorState(null); setWaitResetTick((tick) => tick + 1) },
    cancel: async () => {
      if (!job) return
      setCancelErrorState(null)
      try {
        await cancelMutation.mutateAsync(job.token)
        stopWatching()
        setSilentWaitKey(null)
        queryClient.setQueryData<PlatformUpdateInfo>(platformQueryKeys.update(), (current) =>
          current ? { ...current, job: null } : current,
        )
      } catch (error) {
        if (waitKey) {
          setCancelErrorState({
            key: waitKey,
            message: error instanceof Error ? error.message : 'Couldn’t cancel the update.',
          })
        }
        void queryClient.invalidateQueries({ queryKey: platformQueryKeys.update() })
        void queryClient.invalidateQueries({ queryKey: ['update-progress', job.token] })
      }
    },
    remindTomorrow: () => { if (hideKey && latest) writeStored(hideKey, serializeUpdateHide(remindAboutUpdateTomorrow(latest.version, Date.now()))) },
    skip: () => { if (hideKey && latest) writeStored(hideKey, serializeUpdateHide(skipUpdate(latest.version))) },
    undo: () => { if (hideKey) writeStored(hideKey, null) },
  }
}
