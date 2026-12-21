import { useQuery } from '@tanstack/react-query'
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

  const kind: UpdateCardKind | null = !info ? null
    : jobState === 'rollback-failed' ? 'rollback'
    : jobState === 'failed' ? 'failed'
    : jobState === 'running' || jobState === 'restarting' ? 'running'
    : info.updateAvailable && latest ? (info.canUpdate ? 'available' : 'blocked')
    : null
  const hidden = (kind === 'available' || kind === 'blocked') && latest ? isUpdateCardHidden(hide, latest.version, now) : false

  const progress = useQuery<UpdateProgress>({
    queryKey: ['update-progress', job?.token],
    queryFn: () => getUpdateProgress(job!.token),
    enabled: kind === 'running' && Boolean(job),
    refetchInterval: POLL_MS,
    retry: false,
  })

  return {
    info,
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
