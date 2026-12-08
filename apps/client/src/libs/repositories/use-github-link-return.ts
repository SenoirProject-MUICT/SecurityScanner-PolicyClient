import { useEffect, useRef } from 'react'
import { useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { usePullRequestActions } from './hooks'

const linkErrors: Record<string, string> = {
  cancelled: 'You cancelled on GitHub, so your account was not authorized.',
  expired: 'The authorization request expired after 10 minutes. Click Authorize GitHub to try again.',
  github_error: 'GitHub returned an error while authorizing. Try again in a moment.',
}
function messageOf(cause: unknown) { return cause instanceof Error ? cause.message : 'Please try again.' }

/** Finishes "Authorize GitHub" when GitHub sends the browser back to this page with a one-time code. */
export function useGithubLinkReturn(requestId: string) {
  const [params, setParams] = useSearchParams()
  const { completeLink } = usePullRequestActions(requestId)
  const handled = useRef('')
  const code = params.get('github_link_code')
  const state = params.get('github_link_state')
  const failure = params.get('github_link_error')

  useEffect(() => {
    const key = code ?? failure
    if (!key || handled.current === key) return
    handled.current = key
    setParams((current) => {
      const next = new URLSearchParams(current)
      for (const name of ['github_link_code', 'github_link_state', 'github_link_error']) next.delete(name)
      return next
    }, { replace: true })
    if (failure) { toast.error('GitHub was not authorized', { description: linkErrors[failure] ?? linkErrors.github_error }); return }
    if (code && state) {
      completeLink({ code, state }).then(
        ({ login }) => toast.success('GitHub authorized', { description: `You can now act on pull requests as @${login}.` }),
        (cause) => toast.error('GitHub was not authorized', { description: messageOf(cause) }),
      )
    }
  }, [code, state, failure, setParams, completeLink])
}
