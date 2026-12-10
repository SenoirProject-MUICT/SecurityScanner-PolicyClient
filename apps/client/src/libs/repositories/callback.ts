export type GithubCallbackReason =
  | 'invalid_state'
  | 'expired_state'
  | 'not_admin'
  | 'cancelled'
  | 'approval_requested'
  | 'installation_not_found'
  | 'installation_not_accessible'
  | 'already_connected'
  | 'github_error'

export const githubCallbackMessages: Record<GithubCallbackReason, string> = {
  invalid_state: 'The connection request could not be verified. Start again with Connect GitHub on your workspace’s Code review page.',
  expired_state: 'The connection request expired after 10 minutes. Click Connect GitHub to start again.',
  not_admin: 'Only workspace admins can connect GitHub.',
  cancelled: 'You cancelled on GitHub, so nothing was connected.',
  approval_requested: 'GitHub sent your request to the organization’s owners. Once an owner approves it, click Connect GitHub again.',
  installation_not_found: 'GitHub could not find that installation. Click Connect GitHub to try again.',
  installation_not_accessible: 'Your GitHub account cannot see every repository selected for the app, so nothing was connected. Ask someone with access to all of them to connect, or narrow the app’s repository selection on GitHub. A suspended installation must be unsuspended first.',
  already_connected: 'That GitHub account is already connected to another workspace. Disconnect it there first, or install the app on a different account.',
  github_error: 'GitHub returned an error while connecting. Try again in a moment.',
}

export type GithubCallbackOutcome =
  | { kind: 'connected' }
  /** The app was just installed. Only the signed-in user who started can finish connecting it. */
  | { kind: 'confirm'; token: string; installationId: number }
  /** The app was already installed, so the admin picks which account to connect. */
  | { kind: 'choose'; token: string }
  | { kind: 'error'; reason: GithubCallbackReason; message: string }

const reasons = Object.keys(githubCallbackMessages) as GithubCallbackReason[]

function isGithubCallbackReason(value: string | null): value is GithubCallbackReason {
  return reasons.some((reason) => reason === value)
}

/** Reads the query string GitHub's callback redirect leaves behind; null when there is none. */
export function parseGithubCallback(params: URLSearchParams): GithubCallbackOutcome | null {
  const result = params.get('github')
  if (result === 'connected') return { kind: 'connected' }
  const token = params.get('token')
  if (result === 'choose' && token) return { kind: 'choose', token }
  const installationId = Number(params.get('installation'))
  if (result === 'confirm' && token && installationId) return { kind: 'confirm', token, installationId }
  if (result !== 'error') return null
  const value = params.get('reason')
  const reason = isGithubCallbackReason(value) ? value : 'github_error'
  return { kind: 'error', reason, message: githubCallbackMessages[reason] }
}

export function withoutGithubCallback(params: URLSearchParams) {
  const next = new URLSearchParams(params)
  for (const key of ['github', 'reason', 'token', 'installation']) next.delete(key)
  return next
}
