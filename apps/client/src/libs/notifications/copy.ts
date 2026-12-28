import type { RuleRole } from './types'

/** Plain-language wording for the ten configurable workspace events. The server only sends the type. */
export const eventCopy: Record<string, { label: string; tip: string }> = {
  'workspace.member_joined': { label: 'A member joins', tip: 'Someone accepts an invitation or uses a join code and becomes a member of this workspace.' },
  'workspace.member_left': { label: 'A member leaves', tip: 'A member leaves the workspace, or the Owner removes them.' },
  'workspace.invitation_answered': { label: 'An invitation is answered', tip: 'Someone accepts or declines an invitation the Owner sent. Only the Owner can receive this.' },
  'workspace.member_role_changed': { label: 'A member’s role changes', tip: 'The Owner moves someone between Security admin and Reviewer.' },
  'workspace.github_sync_failed': { label: 'GitHub sync fails', tip: 'Zentra could not read a connected repository, so its pull requests may be out of date.' },
  'workspace.github_connection_lost': { label: 'GitHub connection is lost', tip: 'The GitHub App was disconnected or lost access. Only the Owner can reconnect it, so only the Owner can receive this.' },
  'workspace.scan_blocked': { label: 'A scan blocks a pull request', tip: 'A trusted scan blocked a pull request. Reported once until it passes and is blocked again, at most once a day.' },
  'workspace.policy_changed': { label: 'A policy is changed', tip: 'Someone changes an active policy. Several edits within an hour count as one. Off by default.' },
  'workspace.policy_ending_soon': { label: 'A policy is about to end', tip: 'Sent 14 days and 1 day before a policy ends. The person who wrote it always gets it, unless they turned off workspace notifications.' },
  'workspace.policy_waiting_approval': { label: 'A policy waits for approval', tip: 'Sent to people who can approve policies, except the person who sent it in.' },
  'workspace.policy_approved': { label: 'Your policy is approved', tip: 'Sent to the person who submitted the policy.' },
  'workspace.policy_rejected': { label: 'Your policy is rejected', tip: 'Sent to the person who submitted the policy. The reason stays in Zentra.' },
  'workspace.policy_read_required': { label: 'A policy needs to be read', tip: 'Sent when you are asked to read a policy and confirm it, and when an owner or security admin sends a reminder.' },
}

export const roleCopy: Record<RuleRole, { label: string; tip: string }> = {
  owner: { label: 'Owner', tip: 'The person who owns this workspace and manages its members, settings and GitHub connection.' },
  security_admin: { label: 'Security admin', tip: 'Manages policies, labels and pull request decisions, but not members or workspace settings.' },
  reviewer: { label: 'Reviewer', tip: 'Reads everything and changes nothing. Good for people who only need to stay informed.' },
}
export const roleOrder: RuleRole[] = ['owner', 'security_admin', 'reviewer']

/** The approved order of the workspace rule rows. Types the server adds later keep their server order at the end. */
export const ruleOrder: string[] = [
  'workspace.scan_blocked',
  'workspace.policy_waiting_approval',
  'workspace.policy_changed',
  'workspace.policy_ending_soon',
  'workspace.github_sync_failed',
  'workspace.member_joined',
  'workspace.member_left',
  'workspace.member_role_changed',
  'workspace.invitation_answered',
  'workspace.github_connection_lost',
]

export const categoryCopy = {
  app: { label: 'App notifications', help: 'Zentra updates, maintenance and new releases.', tip: 'Zentra itself: a new version is available, maintenance is scheduled, or release notes are published.' },
  workspace: { label: 'Workspace notifications', help: 'Invitations, role changes and what happens in your workspaces.', tip: 'Everything about your workspaces: invitations, role changes, members joining or leaving, and the events your Owner chose to send you. Turning this off also stops those workspace events.' },
  account: { label: 'Account & security', help: 'Password and sign-in changes.', tip: 'Security notices about your account. They stay on so you never miss a password or sign-in change.' },
} as const

export const eventFallback = (type: string) => ({ label: type.split('.').pop()?.replaceAll('_', ' ') ?? type, tip: '' })

function cleanPolicyName(name: string): string {
  return name.trim().replace(/\s+/g, ' ') || 'Untitled policy'
}

/** Word-for-word request and reminder copy matching the server's notification catalogue. */
export const policyReadNotificationCopy = {
  requestTitle: (policyName: string) => `Please read “${cleanPolicyName(policyName)}” and confirm`,
  requestBody: 'Open the policy, read it, then choose “I have read this”.',
  reminderTitle: (policyName: string) => `Reminder: please read “${cleanPolicyName(policyName)}”`,
} as const
