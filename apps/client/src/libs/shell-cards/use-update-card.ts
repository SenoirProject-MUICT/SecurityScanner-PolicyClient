import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { platformQueryKeys } from '@/libs/platform/hooks'
import { getUpdateProgress, type UpdateProgress } from '@/libs/updates/api'
import { useUpdateInfo } from '@/libs/updates/hooks'
import { useAuth } from '@/stores/auth-store'
import { isUpdateCardHidden, parseUpdateHide, remindAboutUpdateTomorrow, serializeUpdateHide, skipUpdate } from './snooze'
import { updateHideKey, useStoredString, writeStored } from './storage'
import { useNow } from './use-now'

export type UpdateCardKind = 'available' | 'blocked' | 'running' | 'failed' | 'rollback'

const POLL_MS = 2000

/**
 * The new-version card's state. Only the platform owner has update info at all, so everyone else
 * gets `kind: null`. A running or failed update can never be hidden; the owner has to see it.
 */
export function useUpdateCard() {
  const { user } = useAuth()
  const { info } = useUpdateInfo()
  const hideKey = user ? updateHideKey(user.id) : undefined
  const hide = parseUpdateHide(useStoredString(hideKey))
  const now = useNow(hide?.until ?? undefined)
  const latest = info?.latest ?? null
  const job = info?.job ?? null
  const jobState = job?.state

  // `pending` is a job the launcher has not picked up yet; it is already this person's update.
  const summaryRunning = jobState === 'pending' || jobState === 'running' || jobState === 'restarting'
  const progress = useQuery<UpdateProgress>({
    queryKey: ['update-progress', job?.token],
    queryFn: () => getUpdateProgress(job!.token),
    enabled: summaryRunning && Boolean(job),
    refetchInterval: (query) => (query.state.data?.state === 'failed' || query.state.data?.state === 'rollback-failed' || query.state.data?.state === 'succeeded' ? false : POLL_MS),
    // Until the launcher writes its status file the progress endpoint has nothing to say; keep asking.
    retry: false,
  })
  // The platform summary is cached for hours, so a job that ends while the tab is open is read from its own progress.
  const polled = progress.data?.state
  const ended = polled === 'failed' || polled === 'rollback-failed' || polled === 'succeeded'
  const queryClient = useQueryClient()
  useEffect(() => {
    if (ended) void queryClient.invalidateQueries({ queryKey: platformQueryKeys.update() })
  }, [ended, queryClient])
  const effectiveState = polled === 'failed' || polled === 'rollback-failed' || polled === 'restarting' ? polled : jobState

  const kind: UpdateCardKind | null = !info ? null
    : effectiveState === 'rollback-failed' ? 'rollback'
    : effectiveState === 'failed' ? 'failed'
    : effectiveState === 'pending' || effectiveState === 'running' || effectiveState === 'restarting' ? 'running'
    : info.updateAvailable && latest ? (info.canUpdate ? 'available' : 'blocked')
    : null
  const hidden = (kind === 'available' || kind === 'blocked') && latest ? isUpdateCardHidden(hide, latest.version, now) : false

  return {
    info,
    /** The job's state as polled, falling back to the platform summary's. */
    jobState: effectiveState,
    kind: hidden ? null : kind,
    /** Hidden by choice, though it would otherwise show. */
    hidden,
    version: latest?.version ?? job?.to.replace(/^v/, '') ?? '',
    current: info?.currentVersion ?? '',
    needsDatabase: Boolean(info?.releases.some((release) => release.hasMigrations)),
    breaking: Boolean(info?.releases.some((release) => release.breaking)),
    progress: progress.data,
    remindTomorrow: () => { if (hideKey && latest) writeStored(hideKey, serializeUpdateHide(remindAboutUpdateTomorrow(latest.version, Date.now()))) },
    skip: () => { if (hideKey && latest) writeStored(hideKey, serializeUpdateHide(skipUpdate(latest.version))) },
    undo: () => { if (hideKey) writeStored(hideKey, null) },
  }
}
