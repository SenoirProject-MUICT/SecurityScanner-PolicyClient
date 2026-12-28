import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { URL } from 'node:url'
import {
  clearPendingInviteToken,
  consumePreservedPendingInviteToken,
  formatMaskedEmail,
  inviteEmailFailureBadge,
  inviteEmailFailureCopy,
  inviteEmailServiceName,
  inviteLongDate,
  inviteRateLimitMessage,
  inviteShortDate,
  isMaskedEmailMismatch,
  preservePendingInviteTokenOnce,
  readInviteTokenFromHash,
} from './email-invites.ts'

const VALID_TOKEN = 'A'.repeat(43)

describe('readInviteTokenFromHash', () => {
  it('reads a valid 43-char token from #token=...', () => {
    assert.equal(readInviteTokenFromHash(`#token=${VALID_TOKEN}`), VALID_TOKEN)
  })

  it('ignores extra fragment params and preserves the token', () => {
    assert.equal(readInviteTokenFromHash(`#foo=bar&token=${VALID_TOKEN}`), VALID_TOKEN)
  })

  it('rejects missing, short, or invalid tokens', () => {
    assert.equal(readInviteTokenFromHash(''), null)
    assert.equal(readInviteTokenFromHash('#token=short'), null)
    assert.equal(readInviteTokenFromHash(`#token=${'A'.repeat(42)}!`), null)
    assert.equal(readInviteTokenFromHash(`#${VALID_TOKEN}`), null)
  })
})

describe('invite dates use the shared format helpers', () => {
  it('shows short and long dates, adding the year only for another year', () => {
    const current = new Date().getFullYear()
    const earlier = current - 1
    const noon = (year) => `${year}-12-27T12:00:00Z`
    assert.equal(inviteShortDate(noon(current)), 'Dec 27')
    assert.equal(inviteShortDate(noon(earlier)), `Dec 27, ${earlier}`)
    assert.equal(inviteLongDate(noon(current)), 'December 27')
    assert.equal(inviteLongDate(noon(earlier)), `December 27, ${earlier}`)
    assert.equal(inviteShortDate('not a date'), '')
    assert.equal(inviteLongDate('not a date'), '')
  })
})

describe('masked email helpers', () => {
  it('renders server asterisks as two dots', () => {
    assert.equal(formatMaskedEmail('s***@example.com'), 's••@example.com')
    assert.equal(formatMaskedEmail('s••@example.com'), 's••@example.com')
  })

  it('detects obvious mismatches without revealing anything', () => {
    assert.equal(isMaskedEmailMismatch('riley@example.com', 's***@example.com'), true)
    assert.equal(isMaskedEmailMismatch('sam@other.com', 's***@example.com'), true)
    assert.equal(isMaskedEmailMismatch('sam@example.com', 's***@example.com'), false)
    assert.equal(isMaskedEmailMismatch('SAM@EXAMPLE.COM', 's***@example.com'), false)
    assert.equal(isMaskedEmailMismatch('sara@example.com', 's***@example.com'), false)
  })
})

describe('email service failure copy', () => {
  it('names known services, Other, and null accurately', () => {
    assert.equal(inviteEmailServiceName('Brevo'), 'Brevo')
    assert.equal(inviteEmailServiceName('Resend'), 'Resend')
    assert.equal(inviteEmailServiceName('Amazon SES'), 'Amazon SES')
    assert.equal(inviteEmailServiceName('Other'), 'Your mail server')
    assert.equal(inviteEmailServiceName(null), 'The email service')
    assert.equal(inviteEmailServiceName(undefined), 'The email service')

    assert.equal(inviteEmailFailureBadge('Brevo'), 'Brevo can’t send')
    assert.equal(inviteEmailFailureBadge('Other'), 'Mail server can’t send')
    assert.equal(inviteEmailFailureBadge(null), 'Email service can’t send')
  })

  it('uses recipient-specific heading when recipient_rejected', () => {
    const rejected = inviteEmailFailureCopy('Brevo', 'recipient_rejected', 'sam@example.com')
    assert.equal(rejected.heading, 'Brevo can’t send to sam@example.com')
    const general = inviteEmailFailureCopy('Other', 'connection_failed', 'sam@example.com')
    assert.equal(general.heading, 'Your mail server can’t send email right now')
    const unknown = inviteEmailFailureCopy(null, 'provider_rejected', 'sam@example.com')
    assert.equal(unknown.heading, 'The email service can’t send email right now')
  })
})

describe('inviteRateLimitMessage', () => {
  it('formats Retry-After seconds into rounded minutes, hours, or tomorrow', () => {
    assert.equal(inviteRateLimitMessage(480), 'Too many invitations. Try again in 8 minutes.')
    assert.equal(inviteRateLimitMessage(45), 'Too many invitations. Try again in 1 minute.')
    assert.equal(inviteRateLimitMessage(61), 'Too many invitations. Try again in 2 minutes.')
    assert.equal(inviteRateLimitMessage(3600), 'Too many invitations. Try again in 1 hour.')
    assert.equal(inviteRateLimitMessage(7200), 'Too many invitations. Try again in 2 hours.')
    assert.equal(inviteRateLimitMessage(86400), 'Too many invitations. Try again tomorrow.')
  })

  it('falls back when Retry-After is missing', () => {
    assert.equal(inviteRateLimitMessage(undefined), 'Too many invitations. Try again later.')
    assert.equal(inviteRateLimitMessage(0), 'Too many invitations. Try again later.')
  })
})

describe('pending invite token preservation flag', () => {
  it('consumes the preserve flag only once', () => {
    preservePendingInviteTokenOnce()
    assert.equal(consumePreservedPendingInviteToken(), true)
    assert.equal(consumePreservedPendingInviteToken(), false)
  })

  it('clears the preserve flag when clearing the pending token', () => {
    preservePendingInviteTokenOnce()
    clearPendingInviteToken()
    assert.equal(consumePreservedPendingInviteToken(), false)
  })
})

describe('invite creation and rotation bypass React Query MutationCache', () => {
  it('does not wrap createEmailInvite or rotateEmailInvite in useMutation', () => {
    const source = fs.readFileSync(new URL('./hooks.ts', import.meta.url), 'utf8')
    assert.doesNotMatch(source, /useMutation\([\s\S]{0,220}createEmailInvite\(/)
    assert.doesNotMatch(source, /useMutation\([\s\S]{0,220}rotateEmailInvite\(/)
  })
})
