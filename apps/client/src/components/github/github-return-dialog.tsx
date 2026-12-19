import type { ComponentProps } from 'react'
import { useLocation, useSearchParams } from 'react-router'
import { parseGithubAppReturn, withoutGithubAppReturn } from '@/libs/repositories/callback'
import { ConnectGithubDialog } from './connect-github-dialog'

/** A return link can carry an error even if there is no workspace or access was lost. */
export function GithubReturnDialog({ headingId, canRetry = false, onStartManifest }: {
  headingId: string
  canRetry?: boolean
  onStartManifest?: ComponentProps<typeof ConnectGithubDialog>['onStartManifest']
}) {
  const [params, setParams] = useSearchParams()
  const { state } = useLocation()
  const returned = parseGithubAppReturn(params)
  if (!returned) return null
  return <ConnectGithubDialog
    key={returned.reason}
    open returnError={returned} aboveSettings readOnly={!canRetry} onStartManifest={onStartManifest}
    onClose={() => setParams(withoutGithubAppReturn, { replace: true, state })}
    restoreFocus={() => window.requestAnimationFrame(() => document.getElementById(headingId)?.focus({ preventScroll: true }))}
  />
}
