import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test, { after } from 'node:test'
import { setLanguage } from '../i18n/index.ts'
import { dayGroup, relativeTimeShort } from '../format/index.ts'
import { bellName, bellTooltip, filterLabel, notificationCopy, notificationPendingLabel, renderNotification, sourceLabel } from './render.ts'

after(async () => { await setLanguage('en') })

const catalogue = readFileSync(
  path.resolve(import.meta.dirname, '../../../../backend/src/policydesk_api/services/notification_catalogue.py'),
  'utf8',
)
const catalogueTypes = [...catalogue.matchAll(/^\s{4}"([a-z_]+\.[a-z_]+)": NotificationType\(/gm)].map((match) => match[1])

const item = (type, data = {}, extra = {}) => ({
  type,
  title: 'Stored English title',
  body: null,
  data,
  ...extra,
})

/** One real server-shaped sample per notification type (the catalogue is the source of truth). */
const samples = {
  'app.update_available': { data: { version: '2.4.0' }, en: ['Zentra 2.4.0 is available', 'Start the update from Settings > Administration > App update.'] },
  'app.maintenance_scheduled': { data: { when: 'Monday' }, en: ['Maintenance on Monday', 'Zentra will be read-only during this time.'] },
  'app.release_published': { data: { version: '2.3' }, en: ["What's new in Zentra 2.3", null] },
  'app.announcement': { data: {}, stored: true },
  'workspace.invitation_received': {
    data: { name: 'Pim', workspace_name: 'Northwind Platform', role: 'Reviewer' },
    en: ['Pim invited you to Northwind Platform as Reviewer', 'Accept or decline on the Workspaces page.'],
  },
  'workspace.your_role_changed': { data: { role: 'Reviewer' }, en: ['Your role is now Reviewer', null] },
  'workspace.you_were_added': { data: {}, en: ['You were added to the workspace', null] },
  'workspace.you_were_removed': { data: { workspace_name: 'Acme' }, en: ['You were removed from Acme', null] },
  'workspace.member_joined': { data: { name: 'Nok' }, en: ['Nok joined the workspace', null] },
  'workspace.member_left': { data: { name: 'Nok' }, en: ['Nok left the workspace', null] },
  'workspace.invitation_answered': { data: { name: 'Nok', answer: 'accepted' }, en: ['Nok accepted your invitation', null] },
  'workspace.member_role_changed': { data: { actor: 'Mali', name: 'Arun', role: 'Reviewer' }, en: ['Mali made Arun a Reviewer', null] },
  'workspace.github_sync_failed': { data: { repository: 'acme/web' }, en: ['GitHub sync failed for acme/web', 'Check the sync status in Repositories.'] },
  'workspace.github_connection_lost': { data: {}, en: ['The GitHub connection needs to be reconnected', 'Only the Owner can reconnect it.'] },
  'workspace.scan_review_assigned': { data: {}, en: ['A security review was assigned to you', null] },
  'workspace.scan_review_overdue': { data: { number: 42, repository: 'acme/web' }, en: ['Still waiting for your review: #42 in acme/web', null] },
  'workspace.channel_broken': {
    data: { channel: 'alerts', service: 'Slack' },
    en: ["Zentra can't send messages to #alerts in Slack", 'Open Integrations to check or replace this webhook address.'],
  },
  'workspace.scan_blocked': {
    data: { number: 214, repository: 'northwind/payments-api' },
    en: ['A scan blocked pull request #214 in northwind/payments-api', 'The scan check failed on GitHub. A new commit starts a new scan.'],
  },
  'workspace.policy_changed': { data: { name: 'Priya Shah', policy: 'Secrets in source code' }, en: ['Priya Shah changed the policy “Secrets in source code”', null] },
  'workspace.policy_waiting_approval': { data: { policy: 'Secrets in source code' }, en: ['The policy “Secrets in source code” needs your approval', null] },
  'workspace.policy_approved': { data: { name: 'Priya Shah', policy: 'Secrets' }, en: ['Priya Shah approved your policy “Secrets”', null] },
  'workspace.policy_rejected': { data: { name: 'Priya Shah', policy: 'Secrets' }, en: ['Priya Shah rejected your policy “Secrets”', 'The reason stays in Zentra.'] },
  'workspace.policy_ending_soon': {
    data: { policy: 'Incident response basics', end_date: '3 Jan 2027' },
    en: ['Policy ends 3 Jan 2027: “Incident response basics”', 'Edit it to choose a new end date, or let it end.'],
  },
  'workspace.policy_read_required': {
    data: { policy: 'Acceptable use' },
    en: ['Please read “Acceptable use” and confirm', 'Open the policy, read it, then choose “I have read this”.'],
  },
  'workspace.announcement': { data: {}, stored: true },
  'account.password_changed': { data: {}, en: ['Your password was changed', "If this wasn't you, reset your password now."] },
  'account.email_changed': { data: {}, en: ['Your sign-in email was changed', "If this wasn't you, contact your Platform owner."] },
  'account.platform_owner_granted': { data: {}, en: ['You are now the Platform owner', null] },
  'account.mfa_enabled': { data: {}, en: ['Two-step sign-in was turned on', 'Save your backup codes somewhere safe.'] },
  'account.mfa_disabled': { data: {}, en: ['Two-step sign-in was turned off', "If this wasn't you, contact your Platform owner now."] },
  'account.mfa_recovery_scheduled': {
    data: { when: '2026-12-30T12:00:00Z' },
    en: ['Two-step sign-in reset scheduled for 2026-12-30T12:00:00Z', "If this wasn't you, cancel it before the 24-hour wait ends."],
  },
  'account.mfa_recovery_cancelled': { data: {}, en: ['Two-step sign-in reset was cancelled', 'Your current authenticator and backup codes stay active.'] },
  'account.mfa_recovery_completed': { data: {}, en: ['Two-step sign-in was reset', 'Sign in with your password to set up a new authenticator.'] },
}

test('the sample list covers every catalogue type (the 20+ real notifications)', () => {
  assert.ok(catalogueTypes.length >= 20)
  assert.deepEqual([...catalogueTypes].sort(), Object.keys(samples).sort())
})

test('English rendering matches the server catalogue word for word', async () => {
  await setLanguage('en')
  for (const [type, sample] of Object.entries(samples)) {
    if (sample.stored) {
      assert.equal(renderNotification(item(type, sample.data)), null, `${type} keeps the stored title`)
      continue
    }
    const rendered = renderNotification(item(type, sample.data))
    assert.ok(rendered, `missing builder for ${type}`)
    assert.deepEqual([rendered.title, rendered.body], sample.en, type)
  }
})

test('Thai rendering translates every catalogue type and keeps technical words English', async () => {
  await setLanguage('th')
  for (const [type, sample] of Object.entries(samples)) {
    if (sample.stored) continue
    const rendered = renderNotification(item(type, sample.data))
    assert.ok(rendered, `missing Thai builder for ${type}`)
    assert.match(rendered.title, /[\u0E00-\u0E7F]/, `${type} title must be Thai`)
    assert.doesNotMatch(rendered.title + (rendered.body ?? ''), /\{\{|\}\}/, `${type} must not leak placeholders`)
    if (sample.en[1] !== null) assert.match(rendered.body ?? '', /[\u0E00-\u0E7F]/, `${type} body must be Thai`)
  }

  assert.deepEqual(renderNotification(item('workspace.scan_blocked', { number: 214, repository: 'northwind/payments-api' })), {
    title: 'การสแกนบล็อก Pull Request #214 ใน northwind/payments-api',
    body: 'Checks การสแกนไม่ผ่านบน GitHub การ commit ใหม่จะเริ่มการสแกนใหม่',
  })
  assert.deepEqual(renderNotification(item('workspace.policy_read_required', { policy: 'Acceptable use' })), {
    title: 'โปรดอ่าน “Acceptable use” และยืนยัน',
    body: 'เปิดนโยบาย อ่านให้ครบ แล้วเลือก “ฉันได้อ่านแล้ว”',
  })
  assert.match(renderNotification(item('workspace.scan_review_assigned', {})).title, /การตรวจสอบความปลอดภัย/)
  assert.match(renderNotification(item('account.email_changed', {})).body, /เจ้าของแพลตฟอร์ม/)
  assert.match(renderNotification(item('account.platform_owner_granted', {})).title, /เจ้าของแพลตฟอร์ม/)
  assert.match(renderNotification(item('workspace.policy_ending_soon', { policy: 'Incident response basics', end_date: '3 Jan 2027' })).title, /3 ม\.ค\. 2027/)
})

test('roles and answers are translated in Thai notification sentences', async () => {
  await setLanguage('th')
  assert.match(renderNotification(item('workspace.member_role_changed', { actor: 'Mali', name: 'Arun', role: 'Security admin' })).title, /ผู้ดูแลความปลอดภัย/)
  assert.match(renderNotification(item('workspace.invitation_answered', { name: 'Nok', answer: 'declined' })).title, /ปฏิเสธ/)
  await setLanguage('en')
  assert.equal(renderNotification(item('workspace.member_role_changed', { actor: 'Mali', name: 'Arun', role: 'Security admin' })).title, 'Mali made Arun a Security admin')
  assert.equal(renderNotification(item('workspace.invitation_answered', { name: 'Nok', answer: 'declined' })).title, 'Nok declined your invitation')
})

test('ending-soon keeps the author body, translated in Thai', async () => {
  const authorEditor = 'You wrote this policy. Edit it to choose a new end date, or let it end.'
  const authorReadonly = 'You wrote this policy. A security admin can choose a new end date.'
  const data = { policy: 'Access reviews', end_date: '10 Jan 2027' }
  await setLanguage('en')
  assert.equal(renderNotification({ type: 'workspace.policy_ending_soon', data, title: '', body: authorEditor }).body, authorEditor)
  assert.equal(renderNotification({ type: 'workspace.policy_ending_soon', data, title: '', body: authorReadonly }).body, authorReadonly)
  await setLanguage('th')
  assert.match(renderNotification({ type: 'workspace.policy_ending_soon', data, title: '', body: authorEditor }).body, /คุณเป็นผู้เขียนนโยบายนี้/)
  assert.match(renderNotification({ type: 'workspace.policy_ending_soon', data, title: '', body: authorReadonly }).body, /ผู้ดูแลความปลอดภัย/)
})

test('unknown types, missing data and announcements fall back to the stored title and body', async () => {
  await setLanguage('th')
  assert.deepEqual(notificationCopy(item('workspace.future_thing', {}, { title: 'New thing', body: 'Server body' })), { title: 'New thing', body: 'Server body' })
  assert.deepEqual(notificationCopy(item('workspace.scan_blocked', { number: 7 }, { title: 'Stored blocked', body: 'Stored body' })), { title: 'Stored blocked', body: 'Stored body' })
  assert.deepEqual(notificationCopy(item('workspace.announcement', {}, { title: 'Planned downtime', body: 'Read this' })), { title: 'Planned downtime', body: 'Read this' })
  assert.deepEqual(notificationCopy(item('app.announcement', {}, { title: 'Zentra news' })), { title: 'Zentra news', body: null })
})

test('member and person notifications keep the stored title when the name data is missing', async () => {
  await setLanguage('th')
  const joined = { title: 'Nok joined the workspace', body: null }
  const left = { title: 'Nok left the workspace', body: null }
  const answered = { title: 'Nok accepted your invitation', body: null }
  const changed = { title: 'Priya Shah changed the policy “Secrets”', body: null }
  assert.deepEqual(notificationCopy(item('workspace.member_joined', {}, joined)), joined)
  assert.deepEqual(notificationCopy(item('workspace.member_left', { name: '   ' }, left)), left)
  assert.deepEqual(notificationCopy(item('workspace.invitation_answered', { answer: 'accepted' }, answered)), answered)
  assert.deepEqual(notificationCopy(item('workspace.member_role_changed', { name: 'Arun', role: 'Reviewer' }, { title: 'Mali made Arun a Reviewer', body: null })), { title: 'Mali made Arun a Reviewer', body: null })
  assert.deepEqual(notificationCopy(item('workspace.policy_changed', { policy: 'Secrets' }, changed)), changed)
  // With the name present the Thai sentence renders normally.
  assert.equal(notificationCopy(item('workspace.member_joined', { name: 'Nok' }, joined)).title, 'Nok เข้าร่วมพื้นที่ทำงาน')
})

test('English always shows the stored title, even when it differs from the type data', async () => {
  await setLanguage('en')
  assert.deepEqual(notificationCopy(item('workspace.member_joined', { name: 'Nok' }, { title: 'Custom English title' })), { title: 'Custom English title', body: null })
  await setLanguage('th')
  assert.equal(notificationCopy(item('workspace.member_joined', { name: 'Nok' }, { title: 'Custom English title' })).title, 'Nok เข้าร่วมพื้นที่ทำงาน')
})

test('long policy names are cleaned and capped to the 140-character title limit', async () => {
  await setLanguage('en')
  const title = renderNotification(item('workspace.policy_changed', { name: '  Priya   Shah ', policy: 'x'.repeat(200) })).title
  assert.ok(title.length <= 140, `title was ${title.length} characters`)
  assert.match(title, /^Priya Shah changed the policy “xxx/)
  assert.match(title, /…”$/)
})

const labels = [
  ['invitation', { type: 'workspace.invitation_received', category: 'workspace', workspace: null }, 'Invitation', 'คำเชิญ'],
  ['app', { type: 'app.update_available', category: 'app', workspace: null }, 'Zentra', 'Zentra'],
  ['account', { type: 'account.password_changed', category: 'account', workspace: null }, 'Account', 'บัญชี'],
  ['workspace fallback', { type: 'workspace.member_joined', category: 'workspace', workspace: null }, 'Workspace', 'พื้นที่ทำงาน'],
]

test('source, filter, bell and pending labels translate with 100% matching English', async () => {
  await setLanguage('en')
  for (const [, value, en] of labels) assert.equal(sourceLabel(value), en)
  assert.equal(sourceLabel({ type: 'workspace.member_joined', category: 'workspace', workspace: { id: 'w', name: 'Acme Security' } }), 'Acme Security')
  assert.equal(filterLabel('workspace'), 'Workspaces')
  assert.equal(filterLabel('app'), 'Zentra')
  assert.equal(filterLabel('account'), 'Account & security')
  assert.equal(bellName(0), 'Notifications')
  assert.equal(bellName(3), 'Notifications, 3 unread')
  assert.equal(bellTooltip(0), 'Notifications')
  assert.equal(bellTooltip(1), 'Notifications · 1 unread')
  assert.equal(notificationPendingLabel(1), '1 new notification')
  assert.equal(notificationPendingLabel(3), '3 new notifications')

  await setLanguage('th')
  for (const [, value, , th] of labels) assert.equal(sourceLabel(value), th)
  assert.equal(filterLabel('workspace'), 'พื้นที่ทำงาน')
  assert.equal(filterLabel('app'), 'Zentra')
  assert.equal(filterLabel('account'), 'บัญชีและความปลอดภัย')
  assert.equal(bellName(0), 'การแจ้งเตือน')
  assert.equal(bellName(3), 'การแจ้งเตือน, 3 รายการที่ยังไม่อ่าน')
  assert.equal(bellTooltip(3), 'การแจ้งเตือน · ยังไม่อ่าน 3 รายการ')
  assert.equal(notificationPendingLabel(1), 'การแจ้งเตือนใหม่ 1 รายการ')
  assert.equal(notificationPendingLabel(3), 'การแจ้งเตือนใหม่ 3 รายการ')
})

test('notification day groups and short relative times translate in Thai', async () => {
  const now = new Date(2026, 11, 27, 14, 0, 0)
  await setLanguage('th')
  assert.equal(dayGroup(new Date(2026, 11, 27, 12, 0, 0), now), 'วันนี้')
  assert.equal(dayGroup(new Date(2026, 11, 26, 12, 0, 0), now), 'เมื่อวาน')
  assert.equal(dayGroup(new Date(2026, 11, 24, 12, 0, 0), now), 'ก่อนหน้านี้')
  assert.equal(relativeTimeShort(new Date(now.getTime() - 30_000), now), 'เมื่อสักครู่')
  assert.equal(relativeTimeShort(new Date(now.getTime() - 4 * 60_000), now), '4 นาทีที่แล้ว')
  assert.equal(relativeTimeShort(new Date(now.getTime() - 2 * 3_600_000), now), '2 ชม. ที่แล้ว')
  assert.equal(relativeTimeShort(new Date(2026, 11, 26, 12, 0, 0), now), 'เมื่อวาน')
  await setLanguage('en')
  assert.equal(dayGroup(new Date(2026, 11, 27, 12, 0, 0), now), 'Today')
})
