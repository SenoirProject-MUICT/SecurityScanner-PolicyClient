import { ApiError } from '@/libs/api/client'
import i18n from '@/libs/i18n'

/** A 429 from the sign-in or password-change endpoints: the person must wait before trying again. */
export function isSignInRateLimited(cause: unknown): boolean {
  return cause instanceof ApiError && cause.status === 429
}

/** 'Try again in 12 minutes.', or 'Try again in a few minutes.' when no Retry-After came along. */
export function signInRetryText(cause: unknown): string {
  const seconds = cause instanceof ApiError ? cause.retryAfterSeconds : undefined
  if (!seconds || seconds <= 0) return i18n.t('auth.login.rateLimit.fewMinutes')
  const minutes = Math.max(1, Math.ceil(seconds / 60))
  return i18n.t(minutes === 1 ? 'auth.login.rateLimit.minuteOne' : 'auth.login.rateLimit.minuteMany', { minutes })
}

/** The whole line the login page shows for a 429. */
export function signInRateLimitMessage(cause: unknown): string | null {
  return isSignInRateLimited(cause)
    ? i18n.t('auth.login.rateLimit.tooMany', { wait: signInRetryText(cause) })
    : null
}
