export type GithubCallbackReason =
  | 'invalid_state'
  | 'expired_state'
  | 'not_admin'
  | 'cancelled'
  | 'approval_requested'
  | 'installation_not_found'
  | 'installation_not_accessible'
  | 'permission_missing'
  | 'already_connected'
  | 'github_error'

export const githubCallbackMessages: Record<GithubCallbackReason, string> = {
  invalid_state: 'The connection request could not be verified. Start again with Connect GitHub on your workspace’s Repository page.',
  expired_state: 'The connection request expired after 10 minutes. Click Connect GitHub to start again.',
  not_admin: 'Only the workspace owner can connect GitHub.',
  cancelled: 'You cancelled on GitHub, so nothing was connected.',
  approval_requested: 'GitHub sent your request to the organization’s owners. Once an owner approves it, click Connect GitHub again.',
  installation_not_found: 'GitHub could not find that installation. Click Connect GitHub to try again.',
  installation_not_accessible: 'Nothing was connected: you need to be an owner of that GitHub organization. A personal account can only be connected by its owner. A suspended installation must be unsuspended first.',
  permission_missing: 'Nothing was connected: the GitHub App needs the Members permission (read) to check who owns the organization. The platform owner adds it in the App’s settings, then an organization owner approves it.',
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

/** Why GitHub's App creation (the manifest flow) sent the user back without an App. `github_app=error&reason=` */
export type GithubAppErrorReason =
  | 'invalid_state'
  | 'expired_state'
  | 'not_admin'
  | 'cancelled'
  | 'already_connected'
  | 'owner_mismatch'
  | 'github_error'

export const githubAppErrors: Record<GithubAppErrorReason, { title: string; message: string }> = {
  expired_state: { title: 'The link from GitHub expired.', message: 'GitHub’s setup link is valid for 10 minutes. Start again and finish it in one go.' },
  invalid_state: { title: 'We couldn’t verify this request.', message: 'For your security nothing was saved. Start again from Zentra.' },
  not_admin: { title: 'Only workspace owners can connect GitHub.', message: 'Ask an owner to open the GitHub connection in Settings.' },
  cancelled: { title: 'You cancelled on GitHub.', message: 'Nothing was connected. You can start again whenever you like.' },
  already_connected: { title: 'GitHub is already connected.', message: 'Someone connected it while you were away. Refresh to see it.' },
  owner_mismatch: { title: 'GitHub created the app under a different account.', message: 'The app must belong to the account or organization you chose. Start again and keep your choice on GitHub.' },
  github_error: { title: 'GitHub returned an error.', message: 'Nothing was saved. Try again in a moment; if it keeps happening, check the server logs.' },
}

const appErrorReasons = Object.keys(githubAppErrors) as GithubAppErrorReason[]

/** Reads `?github_app=error&reason=` from the callback's redirect; null when it is not there. */
export function parseGithubAppReturn(params: URLSearchParams): { reason: GithubAppErrorReason; title: string; message: string } | null {
  if (params.get('github_app') !== 'error') return null
  const value = params.get('reason')
  const reason = appErrorReasons.find((item) => item === value) ?? 'github_error'
  return { reason, ...githubAppErrors[reason] }
}

export function withoutGithubAppReturn(params: URLSearchParams) {
  const next = withoutGithubCallback(params)
  next.delete('github_app')
  return next
}
