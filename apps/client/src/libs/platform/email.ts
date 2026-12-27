import type { EmailProvider, EmailTestResult, EmailTlsMode } from './types'

export const EMAIL_SERVICE_LIMIT = 20

export type EmailProviderSpec = {
  id: EmailProvider
  name: string
  subtitle: string
  host: string | null
  ports: readonly number[]
  defaultPort: number
  secretLabel: string
  newSecretLabel: string
  secretHelp: string
  usernameLabel: string | null
  usernameHelp: string | null
  fromHelp: string
}

export const EMAIL_PROVIDERS: readonly EmailProviderSpec[] = [
  {
    id: 'brevo',
    name: 'Brevo',
    subtitle: 'Server filled in for you',
    host: 'smtp-relay.brevo.com',
    ports: [587, 465, 2525],
    defaultPort: 587,
    secretLabel: 'SMTP key',
    newSecretLabel: 'New SMTP key',
    secretHelp: 'Use the SMTP key, not the API key. Zentra stores it encrypted and never shows it again.',
    usernameLabel: 'SMTP login',
    usernameHelp: 'In Brevo: Settings, SMTP & API, SMTP tab.',
    fromHelp: 'Brevo must already know this address as a sender.',
  },
  {
    id: 'resend',
    name: 'Resend',
    subtitle: 'Server filled in for you',
    host: 'smtp.resend.com',
    ports: [465, 587],
    defaultPort: 465,
    secretLabel: 'API key',
    newSecretLabel: 'New API key',
    secretHelp: 'In Resend: API Keys. Zentra stores it encrypted and never shows it again.',
    usernameLabel: null,
    usernameHelp: null,
    fromHelp: 'Resend must already have verified this domain.',
  },
  {
    id: 'ses',
    name: 'Amazon SES',
    subtitle: 'You choose the region',
    host: 'email-smtp.{region}.amazonaws.com',
    ports: [587, 465],
    defaultPort: 587,
    secretLabel: 'SMTP password',
    newSecretLabel: 'New SMTP password',
    secretHelp: 'Make these in the Amazon SES console, under SMTP settings. Zentra stores the password encrypted and never shows it again.',
    usernameLabel: 'SMTP username',
    usernameHelp: 'Created in Amazon SES under SMTP settings.',
    fromHelp: 'Amazon SES must already have verified this address or its domain.',
  },
  {
    id: 'other',
    name: 'Other',
    subtitle: 'Any SMTP server',
    host: null,
    ports: [587, 465, 2525],
    defaultPort: 587,
    secretLabel: 'Password',
    newSecretLabel: 'New password',
    secretHelp: 'Zentra stores it encrypted and never shows it again.',
    usernameLabel: 'Username',
    usernameHelp: null,
    fromHelp: 'The address shown in the From line.',
  },
] as const

export const SES_REGIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'us-east-1', label: 'US East (N. Virginia), us-east-1' },
  { value: 'us-east-2', label: 'US East (Ohio), us-east-2' },
  { value: 'us-west-2', label: 'US West (Oregon), us-west-2' },
  { value: 'eu-west-1', label: 'Europe (Ireland), eu-west-1' },
  { value: 'eu-west-2', label: 'Europe (London), eu-west-2' },
  { value: 'eu-central-1', label: 'Europe (Frankfurt), eu-central-1' },
  { value: 'ap-southeast-1', label: 'Asia Pacific (Singapore), ap-southeast-1' },
  { value: 'ap-southeast-2', label: 'Asia Pacific (Sydney), ap-southeast-2' },
  { value: 'ap-northeast-1', label: 'Asia Pacific (Tokyo), ap-northeast-1' },
  { value: 'ap-south-1', label: 'Asia Pacific (Mumbai), ap-south-1' },
]

export function getProviderSpec(provider: EmailProvider): EmailProviderSpec {
  return EMAIL_PROVIDERS.find((item) => item.id === provider) ?? EMAIL_PROVIDERS[0]
}

export function portTlsMode(port: number): EmailTlsMode | null {
  if (port === 465) return 'implicit'
  if (port === 587 || port === 2525) return 'starttls'
  return null
}

export function presetHost(provider: EmailProvider, region?: string | null): string {
  const spec = getProviderSpec(provider)
  if (!spec.host) return ''
  return spec.host.replace('{region}', region || 'us-east-1')
}

export function emailFailureReason(code: string | null | undefined, serviceName: string): string {
  const name = serviceName || 'The email service'
  switch (code) {
    case 'auth_failed':
      return `${name} refused the login or key.`
    case 'tls_failed':
      return `Couldn’t start a secure connection to ${name}. Check the port and encryption.`
    case 'connection_failed':
      return `Couldn’t reach ${name}. Check the server address and port.`
    case 'address_blocked':
      return 'That mail server address isn’t allowed. Use a public server name.'
    case 'recipient_rejected':
      return `${name} refused the test email address.`
    case 'provider_rejected':
      return `${name} refused the email. Check that the sender address or domain is verified there.`
    case 'quota_exceeded':
      return `${name} reached its sending limit. Try again later.`
    case 'credentials_unavailable':
      return `Zentra can’t read the saved login and key for ${name}. Enter them again.`
    case 'attempts_exhausted':
      return `${name} didn’t accept the email after several tries.`
    case 'configuration_changed':
      return 'The email settings changed before the test finished. Send a new test email.'
    default:
      return `${name} couldn’t accept the email right now.`
  }
}

export function formatEmailRateLimit(retryAfterSeconds?: number): string {
  if (!retryAfterSeconds || !Number.isFinite(retryAfterSeconds) || retryAfterSeconds <= 0) {
    return 'Too many tries. Wait a moment and try again.'
  }
  const mins = Math.max(1, Math.ceil(retryAfterSeconds / 60))
  return `Too many tries. Wait ${mins} ${mins === 1 ? 'minute' : 'minutes'} and try again.`
}

export type EmailUnavailableReason = 'off' | 'turned_off' | 'https_required' | 'failing' | 'confirm_off'
export type EmailTipAudience = 'owner' | 'member'

export type EmailStatusTipMap = {
  email: string
  invitations: string
  resets: string
  confirmations: string
}

export function emailStatusTips(
  reason: EmailUnavailableReason,
  audience: EmailTipAudience,
  serviceName?: string,
): EmailStatusTipMap {
  if (audience === 'member') {
    if (reason === 'https_required') {
      return {
        email: 'Email needs HTTPS. Ask your platform owner to set up HTTPS.',
        invitations: 'Email needs HTTPS. Ask your platform owner to set up HTTPS, or share an invite link instead.',
        resets: 'Email needs HTTPS. Ask your platform owner for a one-time reset link.',
        confirmations: 'Email needs HTTPS. Ask your platform owner to set up HTTPS. You can still sign in.',
      }
    }
    if (reason === 'failing') {
      const name = serviceName || 'The email service'
      return {
        email: `${name} can’t send right now. Ask your platform owner to check email settings.`,
        invitations: `${name} can’t send right now. Ask your platform owner to check email settings, or share an invite link instead.`,
        resets: `${name} can’t send right now. Ask your platform owner for a one-time reset link.`,
        confirmations: `${name} can’t send right now. Ask your platform owner to check email settings. You can still sign in.`,
      }
    }
    return {
      email: 'Email isn’t connected. Ask your platform owner to connect email.',
      invitations: 'Email isn’t connected. Ask your platform owner to connect email, or share an invite link instead.',
      resets: 'Email isn’t connected. Ask your platform owner for a one-time reset link.',
      confirmations: 'Email isn’t connected. Ask your platform owner to connect email. You can still sign in.',
    }
  }

  if (reason === 'https_required') {
    return {
      email: 'This Zentra uses http. Email needs HTTPS.',
      invitations: 'Email needs HTTPS. Share an invite link instead.',
      resets: 'Email needs HTTPS. Make a one-time reset link instead.',
      confirmations: 'Email needs HTTPS. People can still sign in.',
    }
  }
  if (reason === 'turned_off') {
    return {
      email: 'Email is turned off. Choose a saved service to turn it on.',
      invitations: 'Email is turned off. Share an invite link instead.',
      resets: 'Email is turned off. Make a one-time reset link instead.',
      confirmations: 'Email is turned off. People can still sign in.',
    }
  }
  if (reason === 'confirm_off') {
    return {
      email: 'Email will be turned off.',
      invitations: 'This needs email. Share an invite link instead.',
      resets: 'This needs email. Make a one-time reset link instead.',
      confirmations: 'This needs email. People can still sign in.',
    }
  }
  if (reason === 'failing') {
    const name = serviceName || 'The email service'
    return {
      email: `${name} can’t send right now.`,
      invitations: `${name} can’t send right now. Share an invite link instead.`,
      resets: `${name} can’t send right now. Make a one-time reset link instead.`,
      confirmations: `${name} can’t send right now. People can still sign in.`,
    }
  }
  return {
    email: 'Email isn’t connected. Connect a service to send emails.',
    invitations: 'Email isn’t connected. Share an invite link instead.',
    resets: 'Email isn’t connected. Make a one-time reset link instead.',
    confirmations: 'Email isn’t connected. People can still sign in.',
  }
}

const REGION_RE = /^[a-z]{2}(-gov)?-[a-z]+-[0-9]$/
const PRIVATE_TLDS = new Set(['localhost', 'local', 'localdomain', 'internal', 'arpa', 'invalid', 'test', 'example', 'onion'])
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

function hasControls(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 31 || code === 127 || code === 0x2028 || code === 0x2029) return true
  }
  return false
}

function isAllowedHostname(raw: string): boolean {
  const name = raw.trim().toLowerCase().replace(/\.$/, '')
  if (!name || name.length > 253 || hasControls(name)) return false
  const parts = name.split('.')
  if (parts.length < 2) return false
  const tld = parts[parts.length - 1]
  if (!/^[a-z]/.test(tld) || PRIVATE_TLDS.has(tld)) return false
  return parts.every((part) => LABEL_RE.test(part))
}

export type EmailServiceDraft = {
  mode: 'create' | 'edit'
  provider: EmailProvider
  label: string
  fromEmail: string
  fromName: string
  username: string
  secret: string
  region: string
  host: string
  port: string
  tlsMode: EmailTlsMode
  currentPassword: string
  hostChanged: boolean
}

export type EmailFormFieldKey =
  | 'label'
  | 'fromEmail'
  | 'fromName'
  | 'username'
  | 'secret'
  | 'region'
  | 'host'
  | 'port'
  | 'tlsMode'
  | 'currentPassword'

export type EmailFormErrors = Partial<Record<EmailFormFieldKey, string>>

export function validateEmailServiceDraft(draft: EmailServiceDraft): EmailFormErrors {
  const errors: EmailFormErrors = {}
  const spec = getProviderSpec(draft.provider)

  const label = draft.label.trim()
  if (!label) errors.label = 'Enter a name for this service.'
  else if (label.length > 80 || hasControls(label)) errors.label = 'Keep the name to 80 characters without line breaks.'

  const fromName = draft.fromName.trim()
  if (!fromName) errors.fromName = 'Enter the sender name.'
  else if (fromName.length > 80 || hasControls(fromName)) errors.fromName = 'Keep the sender name to 80 characters without line breaks.'

  const fromEmail = draft.fromEmail.trim()
  if (!fromEmail) errors.fromEmail = 'Enter the email address to send from.'
  else if (hasControls(fromEmail) || !EMAIL_RE.test(fromEmail)) errors.fromEmail = 'Enter one valid email address.'

  if (draft.provider === 'ses') {
    if (!REGION_RE.test(draft.region.trim())) errors.region = 'Choose an Amazon SES region.'
  }

  if (draft.provider === 'other') {
    if (!isAllowedHostname(draft.host)) errors.host = 'Use a public server name (not localhost or an IP address).'
  }

  if (!/^[0-9]+$/.test(draft.port.trim())) {
    errors.port = 'Enter a port number (465, 587 or 2525).'
  } else {
    const portNum = Number(draft.port.trim())
    const allowedPorts = draft.provider === 'other' ? [465, 587, 2525] : spec.ports
    if (!allowedPorts.includes(portNum)) {
      errors.port = `Use port ${allowedPorts.join(', ')}.`
    } else if (draft.provider === 'other' && portTlsMode(portNum) !== draft.tlsMode) {
      errors.tlsMode = 'Use implicit TLS on port 465, and STARTTLS on ports 587 and 2525.'
    }
  }

  const needsUsername =
    draft.provider !== 'resend'
    && (draft.mode === 'create' || (draft.provider === 'other' && draft.hostChanged))
  if (needsUsername) {
    if (!draft.username.trim()) errors.username = `Enter the ${spec.usernameLabel?.toLowerCase() ?? 'username'}.`
    else if (draft.username.length > 256 || hasControls(draft.username)) errors.username = 'Check this value and remove line breaks.'
  } else if (draft.username && (draft.username.length > 256 || hasControls(draft.username))) {
    errors.username = 'Check this value and remove line breaks.'
  }

  const needsSecret = draft.mode === 'create' || draft.hostChanged
  if (needsSecret) {
    if (!draft.secret) errors.secret = `Enter the ${spec.secretLabel.toLowerCase()}.`
    else if (draft.secret.length > 1024 || hasControls(draft.secret)) errors.secret = 'Check this value and remove line breaks.'
  } else if (draft.secret && (draft.secret.length > 1024 || hasControls(draft.secret))) {
    errors.secret = 'Check this value and remove line breaks.'
  }

  if (!draft.currentPassword) errors.currentPassword = 'Enter your Zentra password.'

  return errors
}

/**
 * Matches the backend's `require_https()` loopback check: `localhost`, `::1`, or `127.x.x.x`
 * count as this computer, so plain HTTP is allowed there.
 */
export function isLocalEmailHostname(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!clean) return false
  if (clean === 'localhost' || clean === '::1') return true
  const parts = clean.split('.')
  if (parts.length !== 4 || parts[0] !== '127') return false
  return parts.every((part) => /^[0-9]{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)
}

export type PollEmailTestOutcome = {
  result: EmailTestResult
  timedOut: boolean
}

function isNonTransientPollError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('status' in error)) return false
  const status = (error as { status?: unknown }).status
  return status === 401 || status === 403 || status === 404
}

/**
 * Polls a queued test email until it settles or reaches `maxAttempts`.
 * Survives brief network/5xx blips (up to `maxConsecutiveErrors` in a row) so a single drop does
 * not waste one of the owner's 3 hourly test sends. Returns `timedOut: true` if still waiting.
 */
export async function pollEmailTest(
  initial: EmailTestResult,
  options: {
    signal: AbortSignal
    fetchTest: (testId: string) => Promise<EmailTestResult>
    onProgress: (result: EmailTestResult) => void
    intervalMs?: number
    maxAttempts?: number
    maxConsecutiveErrors?: number
  },
): Promise<PollEmailTestOutcome | null> {
  const intervalMs = options.intervalMs ?? 1000
  const maxAttempts = options.maxAttempts ?? 90
  const maxConsecutiveErrors = options.maxConsecutiveErrors ?? 3

  let current = initial
  let attempts = 0
  let consecutiveErrors = 0
  options.onProgress(current)

  while (
    (current.delivery.state === 'queued' || current.delivery.state === 'sending')
    && attempts < maxAttempts
  ) {
    attempts += 1
    await new Promise<void>((resolve) => {
      const timer = globalThis.setTimeout(resolve, intervalMs)
      options.signal.addEventListener('abort', () => {
        globalThis.clearTimeout(timer)
        resolve()
      }, { once: true })
    })
    if (options.signal.aborted) return null
    try {
      current = await options.fetchTest(current.id)
      consecutiveErrors = 0
      if (options.signal.aborted) return null
      options.onProgress(current)
    } catch (error) {
      if (options.signal.aborted) return null
      if (isNonTransientPollError(error)) throw error
      consecutiveErrors += 1
      if (consecutiveErrors >= maxConsecutiveErrors) throw error
    }
  }

  const timedOut = current.delivery.state === 'queued' || current.delivery.state === 'sending'
  return { result: current, timedOut }
}
