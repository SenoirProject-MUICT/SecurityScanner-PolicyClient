import { ApiError } from '@/libs/api/client'

/** A 429 from the sign-in or password-change endpoints: the person must wait before trying again. */
export function isSignInRateLimited(cause: unknown): boolean {
  return cause instanceof ApiError && cause.status === 429
}

/** 'Try again in 12 minutes.', or 'Try again in a few minutes.' when no Retry-After came along. */
export function signInRetryText(cause: unknown): string {
  const seconds = cause instanceof ApiError ? cause.retryAfterSeconds : undefined
  if (!seconds || seconds <= 0) return 'Try again in a few minutes.'
  const minutes = Math.max(1, Math.ceil(seconds / 60))
  return `Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`
}

/** The whole line the login page shows for a 429. */
export function signInRateLimitMessage(cause: unknown): string | null {
  return isSignInRateLimited(cause) ? `Too many sign-in attempts. ${signInRetryText(cause)}` : null
}
