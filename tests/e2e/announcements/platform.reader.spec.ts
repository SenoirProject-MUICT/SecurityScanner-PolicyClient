import { expect, test } from '../support/fixtures'
import { announcementItem, mockAnnouncementFeed } from '../support/announcements'
import { openMockWorkspace } from '../support/mock-workspace'
import { bell, panel, seedNotifications } from '../support/notifications'
import { seedPlatform } from '../support/platform'

test.skip(({ mode }) => mode !== 'mock', 'Mock announcement API')

test('a member confirms a server-wide announcement first, sees it in the line and finds it in the bell @regression', async ({ team }) => {
  const page = await team.as('reviewer')
  await mockAnnouncementFeed(page, [
    announcementItem('platform-maintenance', {
      scope: 'platform', workspaceId: null, createdByName: 'Maya Chen',
      headline: 'Zentra is down for maintenance on Saturday',
      details: 'Save your work before 20:00. You can sign in again at 21:00.',
    }),
    announcementItem('Workspace review', {
      createdByName: 'Alex Morgan', headline: 'Access review starts on Monday',
      details: 'Link your GitHub account before then.',
    }),
    announcementItem('Platform note', {
      scope: 'platform', workspaceId: null, level: 'normal', createdByName: 'Maya Chen',
      headline: 'New audit log', details: 'Open the audit log to see changes.',
    }),
  ])
  await seedNotifications(page, [{
    title: 'Zentra is down for maintenance on Saturday', type: 'app.announcement', category: 'app',
    data: { announcement_id: 'platform-maintenance' }, workspace: null,
  }])
  await page.goto(`/${team.workspaceId}`)

  const platformWindow = page.getByRole('dialog', { name: 'Zentra is down for maintenance on Saturday' })
  await expect(platformWindow).toBeVisible()
  await expect(platformWindow).toContainText('Maya Chen, platform owner')
  await expect(platformWindow).toContainText('1 of 2.')
  await expect(platformWindow).toContainText('Maya Chen sees how many have confirmed.')
  await platformWindow.getByRole('button', { name: 'I have read this' }).click()

  const workspaceWindow = page.getByRole('dialog', { name: 'Access review starts on Monday' })
  await expect(workspaceWindow).toBeVisible()
  await expect(workspaceWindow).toContainText('Alex Morgan sees who has confirmed.')
  await workspaceWindow.getByRole('button', { name: 'I have read this' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  const line = page.getByRole('region', { name: 'Important announcement' })
  await expect(line).toContainText('Zentra is down for maintenance on Saturday')
  await expect(line).toContainText('Confirmed')
  const note = page.getByRole('region', { name: 'Workspace announcement' })
  await expect(note).toContainText('New audit log')
  await expect(note).toContainText('Maya Chen, platform owner')
  await note.getByRole('button', { name: 'Got it' }).click()
  await expect(note).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: 'Closed' })).toBeVisible()

  await bell(page).click()
  await panel(page).getByRole('link', { name: /Zentra is down for maintenance on Saturday/ }).click()
  const reopened = page.getByRole('dialog', { name: 'Zentra is down for maintenance on Saturday' })
  await expect(reopened).toBeVisible()
  await expect(reopened.getByText(/You confirmed on /)).toBeVisible()
  await expect(reopened.getByRole('button', { name: 'I have read this' })).toHaveCount(0)
})

test('the server-wide line stacks with the maintenance banner and a workspace note @regression', async ({ page }) => {
  await seedPlatform(page, { owner: true, maintenance: { enabled: true } })
  await mockAnnouncementFeed(page, [
    announcementItem('Platform stacking', { scope: 'platform', workspaceId: null, headline: 'Platform notice', createdByName: 'Maya Chen' }),
    announcementItem('Workspace stacking', { headline: 'Workspace review', createdByName: 'Alex Morgan' }),
    announcementItem('Workspace note', { level: 'normal', headline: 'A workspace note', details: 'Please read this.' }),
  ])
  await openMockWorkspace(page, { path: '', shell: false })

  const platformWindow = page.getByRole('dialog', { name: 'Platform notice' })
  await expect(platformWindow).toBeVisible()
  await platformWindow.getByRole('button', { name: 'I have read this' }).click()
  const workspaceWindow = page.getByRole('dialog', { name: 'Workspace review' })
  await expect(workspaceWindow).toBeVisible()
  await workspaceWindow.getByRole('button', { name: 'I have read this' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  const banner = page.getByRole('region', { name: 'Maintenance mode is on' })
  const line = page.getByRole('region', { name: 'Important announcement' })
  const note = page.getByRole('region', { name: 'Workspace announcement' })
  await expect(banner).toBeVisible()
  await expect(line).toContainText('Platform notice')
  await expect(note).toContainText('A workspace note')
  const bannerBox = await banner.boundingBox()
  const lineBox = await line.boundingBox()
  expect(bannerBox && lineBox && lineBox.y >= bannerBox.y + bannerBox.height - 1).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440)
})

test('a member reads and confirms a server-wide announcement on a phone @mobile', async ({ team }) => {
  const page = await team.as('reviewer')
  await page.setViewportSize({ width: 390, height: 844 })
  await mockAnnouncementFeed(page, [
    announcementItem('Platform phone', {
      scope: 'platform', workspaceId: null, createdByName: 'Maya Chen',
      headline: 'Zentra is down for maintenance on Saturday',
      details: 'Save your work before 20:00. You can sign in again at 21:00.',
    }),
  ])
  await page.goto(`/${team.workspaceId}`)
  const window = page.getByRole('dialog', { name: 'Zentra is down for maintenance on Saturday' })
  await expect(window).toBeVisible()
  await expect(window).toContainText('Maya Chen, platform owner')
  await expect(window).toContainText('Maya Chen sees how many have confirmed.')
  await window.getByRole('button', { name: 'I have read this' }).click()
  await expect(window).toHaveCount(0)
  const line = page.getByRole('region', { name: 'Important announcement' })
  await expect(line).toContainText('Zentra is down for maintenance on Saturday')
  await expect(line).toContainText('Confirmed')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await expect(page.getByRole('main')).toBeVisible()
})
