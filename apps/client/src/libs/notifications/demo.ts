import type { AppNotification } from './types'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * Sample notifications a person sees in mock mode. Every type is a real server type from
 * notification_catalogue.py, and the wording follows the same catalogue; a unit test checks the names.
 */
export function demoNotifications(now = Date.now()): AppNotification[] {
  const make = (n: number, ago: number, values: Partial<AppNotification> & Pick<AppNotification, 'title' | 'category' | 'type'>): AppNotification => ({
    id: `demo-${n}`, body: null, link: null, workspace: null, createdAt: new Date(now - ago).toISOString(), readAt: null, ...values,
  })
  const acme = { id: 'demo-workspace', name: 'Acme Security' }
  return [
    make(1, 4 * MINUTE, { category: 'workspace', type: 'workspace.scan_blocked', title: 'A scan blocked pull request #142 in acme/payments-api', body: 'The scan check failed on GitHub. A new commit starts a new scan.', link: '/repositories/repo-1/pr-142', workspace: acme }),
    make(2, HOUR, { category: 'workspace', type: 'workspace.github_sync_failed', title: 'GitHub sync failed for acme/web', body: 'Check the sync status in Repositories.', link: '/repositories', workspace: acme }),
    make(3, 2 * HOUR, { category: 'workspace', type: 'workspace.invitation_received', title: 'Pim invited you to Northwind Platform as Reviewer', link: '/' }),
    make(4, 26 * HOUR, { category: 'app', type: 'app.update_available', title: 'Zentra 2.4.0 is available', body: 'Start the update from Settings > Administration > App update.', link: '/?settings=admin-update' }),
    make(5, 27 * HOUR, { category: 'workspace', type: 'workspace.member_joined', title: 'Nok joined the workspace', link: '/workspace-management?section=members', workspace: acme, readAt: new Date(now - 20 * HOUR).toISOString() }),
    make(6, 4 * DAY, { category: 'account', type: 'account.password_changed', title: 'Your password was changed', body: "If this wasn't you, reset your password now.", link: '/settings', readAt: new Date(now - 4 * DAY).toISOString() }),
    make(7, 9 * DAY, { category: 'app', type: 'app.release_published', title: "What's new in Zentra 2.3", link: '/?settings=whats-new', readAt: new Date(now - 8 * DAY).toISOString() }),
    make(8, 12 * DAY, { category: 'workspace', type: 'workspace.member_role_changed', title: 'Mali made Arun a Reviewer', link: '/workspace-management?section=members', workspace: acme, readAt: new Date(now - 11 * DAY).toISOString() }),
    make(9, 12 * MINUTE, { category: 'workspace', type: 'workspace.scan_review_assigned', title: 'A security review was assigned to you', link: '/security-reviews/review-1', data: { review_id: 'review-1' } }),
    make(10, 25 * MINUTE, { category: 'workspace', type: 'workspace.policy_waiting_approval', title: 'The policy “Secrets in source code” needs your approval', link: '/policies/policy-2', workspace: acme }),
    make(11, 3 * HOUR, { category: 'workspace', type: 'workspace.policy_approved', title: 'Maya Chen approved your policy “Access reviews every quarter”', link: '/policies/policy-3', workspace: acme }),
    make(12, 5 * HOUR, { category: 'workspace', type: 'workspace.policy_rejected', title: 'Maya Chen rejected your policy “Contractor access to staging”', body: 'The reason stays in Zentra.', link: '/policies/policy-4', workspace: acme }),
    make(13, 8 * HOUR, { category: 'workspace', type: 'workspace.policy_read_required', title: 'Please read “Acceptable use” and confirm', body: 'Open the policy, read it, then choose “I have read this”.', link: '/policies/policy-5', workspace: acme }),
    make(14, 14 * HOUR, { category: 'workspace', type: 'workspace.policy_ending_soon', title: 'Policy ends 3 Jan 2027: “Incident response basics”', body: 'Edit it to choose a new end date, or let it end.', link: '/policies/policy-1', workspace: acme, data: { policy_id: 'policy-1', policy: 'Incident response basics', end_date: '3 Jan 2027', days_before: 14 } }),
    make(15, 20 * HOUR, { category: 'workspace', type: 'workspace.policy_changed', title: 'Mali changed the policy “Secrets in source code”', link: '/policies/policy-2', workspace: acme, readAt: new Date(now - 2 * HOUR).toISOString() }),
    make(16, 30 * HOUR, { category: 'workspace', type: 'workspace.github_connection_lost', title: 'The GitHub connection needs to be reconnected', body: 'Only the Owner can reconnect it.', link: '/workspace-management?section=integrations', workspace: acme, readAt: new Date(now - 20 * HOUR).toISOString() }),
  ]
}
