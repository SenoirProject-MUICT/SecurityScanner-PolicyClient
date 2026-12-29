import type { ChannelProvider } from './types'

export type ChannelEventDefinition = {
  key: string
  group: 'scans' | 'policies' | 'workspace'
  label: string
  exampleWithNames: string
  exampleWithoutNames: string
  defaultEnabled: boolean
}

export const CHANNEL_EVENT_GROUPS = [
  { id: 'scans', title: 'Scans and reviews' },
  { id: 'policies', title: 'Policies' },
  { id: 'workspace', title: 'Workspace' },
] as const

export const CHANNEL_EVENTS: readonly ChannelEventDefinition[] = [
  {
    key: 'workspace.scan_blocked',
    group: 'scans',
    label: 'A scan blocks a pull request',
    exampleWithNames: 'A scan blocked pull request #214 in northwind/payments-api.',
    exampleWithoutNames: 'A scan blocked a pull request.',
    defaultEnabled: true,
  },
  {
    key: 'workspace.scan_review_assigned',
    group: 'scans',
    label: 'A security review is waiting',
    exampleWithNames: 'Pull request #209 in northwind/web-store needs a security review. Assigned to Priya Shah.',
    exampleWithoutNames: 'A pull request needs a security review.',
    defaultEnabled: true,
  },
  {
    key: 'workspace.scan_review_overdue',
    group: 'scans',
    label: 'A security review has waited more than a day',
    exampleWithNames: 'Pull request #209 in northwind/web-store has waited more than a day for a security review.',
    exampleWithoutNames: 'A security review has waited more than a day.',
    defaultEnabled: true,
  },
  {
    key: 'workspace.policy_published',
    group: 'policies',
    label: 'A policy is published',
    exampleWithNames: 'Priya Shah published the policy “Secrets in source code”.',
    exampleWithoutNames: 'A policy was published.',
    defaultEnabled: true,
  },
  {
    key: 'workspace.policy_changed',
    group: 'policies',
    label: 'An active policy is changed',
    exampleWithNames: 'Priya Shah changed the policy “Secrets in source code”.',
    exampleWithoutNames: 'A policy was changed.',
    defaultEnabled: false,
  },
  {
    key: 'workspace.policy_deactivated',
    group: 'policies',
    label: 'A policy is turned off',
    exampleWithNames: 'Alex Morgan turned off the policy “Accessible product design”.',
    exampleWithoutNames: 'A policy was turned off.',
    defaultEnabled: true,
  },
  {
    key: 'workspace.policy_ending_soon',
    group: 'policies',
    label: 'A policy ends soon',
    exampleWithNames: 'The policy “Incident response basics” ends on 3 January 2027.',
    exampleWithoutNames: 'A policy ends in 7 days.',
    defaultEnabled: true,
  },
  {
    key: 'workspace.policy_waiting_approval',
    group: 'policies',
    label: 'A policy waits for approval',
    exampleWithNames: 'The policy “Secrets in source code” is waiting for approval.',
    exampleWithoutNames: 'A policy is waiting for approval.',
    defaultEnabled: false,
  },
  {
    key: 'workspace.github_connection_lost',
    group: 'workspace',
    label: 'The GitHub connection breaks',
    exampleWithNames: 'Zentra lost its connection to the GitHub account northwind-labs.',
    exampleWithoutNames: 'Zentra lost its connection to GitHub.',
    defaultEnabled: true,
  },
  {
    key: 'app.announcement',
    group: 'workspace',
    label: 'The platform owner announces something',
    exampleWithNames: 'Zentra is down for maintenance on 2 January, 20:00 to 21:00.',
    exampleWithoutNames: 'Zentra is down for maintenance on 2 January, 20:00 to 21:00.',
    defaultEnabled: true,
  },
] as const

export const CHANNEL_PROVIDER_LABEL: Record<ChannelProvider, string> = {
  slack: 'Slack',
  discord: 'Discord',
}

const SLACK_HOSTS = new Set(['hooks.slack.com', 'hooks.slack-gov.com'])
const DISCORD_HOSTS = new Set(['discord.com', 'discordapp.com'])
const SLACK_PATH = /^\/services\/(T[A-Z0-9]{6,20})\/(B[A-Z0-9]{6,20})\/([A-Za-z0-9_-]{16,64})$/
const DISCORD_PATH = /^\/api\/webhooks\/([0-9]{15,22})\/([A-Za-z0-9_-]{40,128})$/

export function formatChannelHandle(label: string): string {
  const clean = label.trim().replace(/^#+/, '')
  return clean ? `#${clean}` : ''
}

export function cleanChannelLabel(value: string): string {
  return value.trim().replace(/^#+/, '').trim()
}

export function validateChannelLabel(value: string): string | null {
  const cleaned = cleanChannelLabel(value)
  if (!cleaned) return 'Give the channel a name.'
  if (cleaned.length > 80) return 'Use 80 characters or fewer.'
  if (Array.from(cleaned).some((ch) => ch < ' ' || ch === '\u007f')) return 'Remove line breaks and hidden characters.'
  return null
}

/** Validate Slack or Discord webhook URL format without logging or exposing secrets. */
export function validateWebhookUrlInput(provider: ChannelProvider, raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return 'Paste a webhook address.'
  if (trimmed.length > 512) return 'This address is too long.'
  if (!trimmed.startsWith('https://')) {
    return 'Webhook addresses must start with https://.'
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return provider === 'slack'
      ? 'This isn’t a Slack webhook address. It starts with https://hooks.slack.com/services/'
      : 'This isn’t a Discord webhook address. It starts with https://discord.com/api/webhooks/'
  }
  if (parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash) {
    return 'Remove extra parameters from the webhook address.'
  }
  const host = parsed.hostname.toLowerCase()
  if (provider === 'slack' && DISCORD_HOSTS.has(host)) {
    return 'This address belongs to Discord. Choose Discord above.'
  }
  if (provider === 'discord' && SLACK_HOSTS.has(host)) {
    return 'This address belongs to Slack. Choose Slack above.'
  }
  if (provider === 'slack') {
    if (!SLACK_HOSTS.has(host) || !SLACK_PATH.test(parsed.pathname)) {
      return 'This isn’t a Slack webhook address. It starts with https://hooks.slack.com/services/'
    }
    return null
  }
  if (!DISCORD_HOSTS.has(host) || !DISCORD_PATH.test(parsed.pathname)) {
    return 'This isn’t a Discord webhook address. It starts with https://discord.com/api/webhooks/'
  }
  return null
}

export function neutralizeMentionPreview(text: string): string {
  return text.replace(/@(everyone|here|channel)\b/gi, '(at) $1')
}

export function countEnabledKnownEvents(enabledEvents: readonly string[]): number {
  const allowed = new Set(CHANNEL_EVENTS.map((event) => event.key))
  return new Set(enabledEvents.filter((key) => allowed.has(key))).size
}
