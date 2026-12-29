import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { RepositoryListSkeleton } from '@/components/repository-list'
import { Skeleton } from '@/components/ui/skeleton'
import { StateNotice } from '@/components/state-view/state-view'
import type { GithubCallbackOutcome, GithubCallbackReason } from '@/libs/repositories/callback'
import { useRepositoryConnectionActions } from '@/libs/repositories/hooks'
import { linkFailureReason } from '@/libs/repositories/link-failure'

type FailedOutcome = Extract<GithubCallbackOutcome, { kind: 'error' }>

/** A failed attempt while the workspace is connected: one line, since the page has its own content. */
export function GithubConnectError({ outcome, onDismiss }: { outcome: FailedOutcome; onDismiss: () => void }) {
  const { t } = useTranslation('reviews')
  return <StateNotice kind="error" message={outcome.message} action={{ label: t('github.dismiss'), onClick: onDismiss }} className="mb-4" />
}

/**
 * Finishes connecting after the app was installed on GitHub. The API links an account only for the
 * signed-in user who clicked Connect GitHub, so someone else who followed their link gets an error.
 */
export function GithubFinishConnect({ token, installationId, onLinked, onFailed }: { token: string; installationId: number; onLinked: () => void; onFailed: (reason: GithubCallbackReason | null) => void }) {
  const { t } = useTranslation('reviews')
  const { linkInstallation } = useRepositoryConnectionActions()
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true
    void linkInstallation({ token, installationId }).then(onLinked, (cause) => {
      const reason = linkFailureReason(cause)
      if (!reason) toast.error(t('github.connectFailed'), { description: cause instanceof Error ? cause.message : t('repositories.tryAgainPlease'), duration: 15000 })
      onFailed(reason)
    })
  }, [linkInstallation, token, installationId, onLinked, onFailed, t])

  // The shape of the connected page, so nothing jumps when it arrives.
  return <div>
    <p role="status" className="mb-4 flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:[animation-duration:2.4s]" />{t('github.finishing')}</p>
    <Skeleton aria-hidden="true" className="mb-4 h-6 w-48" />
    <RepositoryListSkeleton />
  </div>
}
