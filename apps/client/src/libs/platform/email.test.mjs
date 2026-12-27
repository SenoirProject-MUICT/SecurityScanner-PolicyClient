import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  EMAIL_PROVIDERS,
  EMAIL_SERVICE_LIMIT,
  emailFailureReason,
  emailStatusTips,
  formatEmailRateLimit,
  portTlsMode,
  validateEmailServiceDraft,
} from './email.ts'

describe('email presets and limits', () => {
  it('lists Brevo first, then Resend, Amazon SES, Other', () => {
    assert.deepEqual(
      EMAIL_PROVIDERS.map((p) => p.id),
      ['brevo', 'resend', 'ses', 'other'],
    )
    assert.equal(EMAIL_SERVICE_LIMIT, 20)
  })

  it('maps submission ports to their required TLS mode', () => {
    assert.equal(portTlsMode(465), 'implicit')
    assert.equal(portTlsMode(587), 'starttls')
    assert.equal(portTlsMode(2525), 'starttls')
    assert.equal(portTlsMode(25), null)
  })
})

describe('safe failure reasons', () => {
  it('returns plain-English safe text for every backend failure code', () => {
    const codes = [
      'address_blocked',
      'connection_failed',
      'tls_failed',
      'auth_failed',
      'recipient_rejected',
      'provider_rejected',
      'quota_exceeded',
      'credentials_unavailable',
      'attempts_exhausted',
      'configuration_changed',
    ]
    for (const code of codes) {
      const text = emailFailureReason(code, 'Brevo')
      assert.ok(text.length > 10, `Expected message for ${code}`)
      assert.ok(!/delivered/i.test(text), `Must not say delivered for ${code}`)
    }
    assert.match(emailFailureReason('auth_failed', 'Brevo'), /Brevo/)
  })

  it('formats 429 Retry-After wait times clearly', () => {
    assert.equal(formatEmailRateLimit(60), 'Too many tries. Wait 1 minute and try again.')
    assert.equal(formatEmailRateLimit(121), 'Too many tries. Wait 3 minutes and try again.')
    assert.equal(formatEmailRateLimit(undefined), 'Too many tries. Wait a moment and try again.')
  })
})

describe('shared email status tips for owners and other people', () => {
  it('gives owner action tips when email is off or needs HTTPS', () => {
    const offOwner = emailStatusTips('off', 'owner')
    assert.match(offOwner.invitations, /invite link/i)
    assert.match(offOwner.resets, /reset link/i)
    assert.match(offOwner.confirmations, /sign in/i)

    const httpOwner = emailStatusTips('https_required', 'owner')
    assert.match(httpOwner.email, /HTTPS/i)
    assert.match(httpOwner.invitations, /HTTPS/i)
  })

  it('tells other people to ask their platform owner without leaking who', () => {
    const offMember = emailStatusTips('off', 'member')
    assert.match(offMember.invitations, /ask your platform owner/i)
    assert.match(offMember.resets, /ask your platform owner/i)
    assert.match(offMember.confirmations, /ask your platform owner/i)

    const httpMember = emailStatusTips('https_required', 'member')
    assert.match(httpMember.email, /ask your platform owner/i)

    const failMember = emailStatusTips('failing', 'member', 'Brevo')
    assert.match(failMember.invitations, /ask your platform owner/i)
  })
})

describe('email service form validation', () => {
  it('validates Other SMTP port, TLS mode, host, username, secret, and password', () => {
    const errors = validateEmailServiceDraft({
      mode: 'create',
      provider: 'other',
      label: '',
      fromEmail: 'not-an-email',
      fromName: 'Zentra',
      username: '',
      secret: '',
      region: '',
      host: 'localhost',
      port: '587',
      tlsMode: 'implicit',
      currentPassword: '',
      hostChanged: false,
    })
    assert.ok(errors.label)
    assert.ok(errors.fromEmail)
    assert.ok(errors.username)
    assert.ok(errors.secret)
    assert.ok(errors.host)
    assert.ok(errors.tlsMode)
    assert.ok(errors.currentPassword)
  })

  it('allows empty secret when editing a non-active service without changing host', () => {
    const errors = validateEmailServiceDraft({
      mode: 'edit',
      provider: 'resend',
      label: 'Resend',
      fromEmail: 'zentra@acme.example',
      fromName: 'Zentra',
      username: '',
      secret: '',
      region: '',
      host: 'smtp.resend.com',
      port: '465',
      tlsMode: 'implicit',
      currentPassword: 'correct-horse-battery',
      hostChanged: false,
    })
    assert.deepEqual(errors, {})
  })

  it('requires secret (and username for Other) when host changes during edit', () => {
    const otherErrors = validateEmailServiceDraft({
      mode: 'edit',
      provider: 'other',
      label: 'Office mail server',
      fromEmail: 'it@acme.example',
      fromName: 'Zentra',
      username: '',
      secret: '',
      region: '',
      host: 'mail2.acme.example',
      port: '587',
      tlsMode: 'starttls',
      currentPassword: 'correct-horse-battery',
      hostChanged: true,
    })
    assert.ok(otherErrors.username)
    assert.ok(otherErrors.secret)
  })

  it('rejects non-digit port strings and requires a region for SES', () => {
    const sesErrors = validateEmailServiceDraft({
      mode: 'create',
      provider: 'ses',
      label: 'Amazon SES',
      fromEmail: 'zentra@acme.example',
      fromName: 'Zentra',
      username: 'user',
      secret: 'fake-key-for-test',
      region: '',
      host: '',
      port: '587abc',
      tlsMode: 'starttls',
      currentPassword: 'pw',
      hostChanged: false,
    })
    assert.ok(sesErrors.region)
    assert.ok(sesErrors.port)
  })
})
