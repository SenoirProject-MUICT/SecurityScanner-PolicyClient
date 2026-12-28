import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { clearMockFlag, focusByKeyboard, mockFlag, readLocal, RULES_KEY, ruleEvents } from '../support/notification-settings'
import { sectionLink, settingsPath } from '../workspace-settings/support'

test.skip(({ mode }) => mode !== 'mock', 'The screen is exercised through the mock client; the backend has its own tests.')

const event = (label: string) => ruleEvents.find((item) => item.label === label)!
const group = (page: Page, label: string) => page.getByRole('group', { name: label })
const sendSwitch = (page: Page, label: string) => group(page, label).getByRole('switch', { name: label })
const roleBox = (page: Page, label: string, role: string) => group(page, label).getByRole('checkbox', { name: `${label}: ${role}` })
const save = (page: Page) => page.getByRole('button', { name: 'Save changes' })

async function open(team: import('../support/fixtures').Team) {
  const page = await team.as('owner')
  await page.goto(settingsPath(team.workspaceId, 'notifications'))
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible()
  await expect(group(page, 'A member joins')).toBeVisible()
  return page
}

test.describe('Workspace settings > Notifications', () => {
  test('is reachable from the menu without a Soon marker and lists the ten events @smoke', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    const link = sectionLink(page, 'Notifications')
    await expect(link).not.toContainText('Soon')
    await link.click()
    await expect(page).toHaveURL(/section=notifications$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible()
    await expect(page.getByRole('group').filter({ has: page.getByRole('switch') })).toHaveCount(10)
  })

  test('resolves each event against its defaults @regression', async ({ team }) => {
    const page = await open(team)
    for (const item of ruleEvents) {
      if (item.defaults.length) await expect(sendSwitch(page, item.label)).toBeChecked()
      else await expect(sendSwitch(page, item.label)).not.toBeChecked()
      for (const role of item.allowed) {
        const box = roleBox(page, item.label, role)
        if (item.defaults.includes(role as never)) await expect(box).toBeChecked()
        else await expect(box).not.toBeChecked()
      }
    }
  })

  test('roles an event cannot go to are locked, with text for screen readers @a11y', async ({ team }) => {
    const page = await open(team)
    const locked = roleBox(page, event('An invitation is answered').label, 'Security admin')
    await expect(locked).toBeDisabled()
    await expect(group(page, 'An invitation is answered')).toContainText('Not available for Security admin')
  })

  test('edits stay a draft until Save changes; Cancel restores @regression', async ({ team }) => {
    const page = await open(team)
    await expect(save(page)).toBeDisabled()
    await roleBox(page, 'A member joins', 'Reviewer').check()
    await expect(save(page)).toBeEnabled()
    expect(await readLocal(page, RULES_KEY)).toBeNull()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(roleBox(page, 'A member joins', 'Reviewer')).not.toBeChecked()
    await expect(save(page)).toBeDisabled()
  })

  test('Save changes sends the edits, says Saved and survives a reload @regression', async ({ team }) => {
    const page = await open(team)
    await roleBox(page, 'A member joins', 'Security admin').check()
    await sendSwitch(page, 'A policy is changed').check()
    await roleBox(page, 'A policy is changed', 'Reviewer').check()
    await save(page).click()
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
    await page.reload()
    await expect(roleBox(page, 'A member joins', 'Security admin')).toBeChecked()
    await expect(sendSwitch(page, 'A policy is changed')).toBeChecked()
    await expect(roleBox(page, 'A policy is changed', 'Reviewer')).toBeChecked()
  })

  test('turning an event off keeps its recipients in the draft @regression', async ({ team }) => {
    const page = await open(team)
    await sendSwitch(page, 'GitHub sync fails').uncheck()
    await expect(roleBox(page, 'GitHub sync fails', 'Security admin')).toBeChecked()
    await expect(roleBox(page, 'GitHub sync fails', 'Security admin')).toBeDisabled()
    await sendSwitch(page, 'GitHub sync fails').check()
    await expect(roleBox(page, 'GitHub sync fails', 'Owner')).toBeChecked()
    await expect(roleBox(page, 'GitHub sync fails', 'Security admin')).toBeChecked()
  })

  test('the end-date reminder row explains who gets it, keeps the author, and locks Reviewers @regression', async ({ team }) => {
    const page = await open(team)
    const label = 'A policy is about to end'
    const reminder = group(page, label)
    await expect(reminder).toBeVisible()
    await expect(sendSwitch(page, label)).toBeChecked()
    await expect(roleBox(page, label, 'Owner')).toBeChecked()
    await expect(roleBox(page, label, 'Security admin')).toBeChecked()
    await expect(roleBox(page, label, 'Reviewer')).toBeDisabled()
    await expect(roleBox(page, label, 'Reviewer')).not.toBeChecked()
    await expect(reminder).toContainText('Not available for Reviewer')
    await expect(page.getByText('policy ending soon', { exact: true })).toHaveCount(0)
  })

  test('the end-date reminder tooltip says when it is sent and that the author still gets it @a11y', async ({ team }) => {
    const page = await open(team)
    await focusByKeyboard(page, group(page, 'A policy is about to end').getByRole('button', { name: 'About A policy is about to end' }))
    const tip = page.getByRole('tooltip').filter({ hasText: 'Sent 14 days and 1 day before a policy ends.' })
    await expect(tip).toBeVisible()
    await expect(tip).toContainText('The person who wrote it always gets it, unless they turned off workspace notifications.')
  })

  test('turning off the end-date reminder saves it off for Owner and Security admin only @regression', async ({ team }) => {
    const page = await open(team)
    const label = 'A policy is about to end'
    await sendSwitch(page, label).uncheck()
    await expect(roleBox(page, label, 'Owner')).toBeChecked()
    await expect(roleBox(page, label, 'Security admin')).toBeChecked()
    await expect(roleBox(page, label, 'Security admin')).toBeDisabled()
    await save(page).click()
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
    const stored = await readLocal<Record<string, Record<string, { enabled: boolean; roles: string[] }>>>(page, RULES_KEY)
    expect(Object.values(stored)[0]['workspace.policy_ending_soon']).toEqual({ enabled: false, roles: ['owner', 'security_admin'] })
    await page.reload()
    await expect(sendSwitch(page, label)).not.toBeChecked()
  })

  test('an enabled event with nobody chosen blocks Save and points at the event @regression', async ({ team }) => {
    const page = await open(team)
    await sendSwitch(page, 'A policy is changed').check()
    await save(page).click()
    await expect(group(page, 'A policy is changed').getByRole('alert')).toContainText('Choose at least one role')
    await expect(roleBox(page, 'A policy is changed', 'Owner')).toBeFocused()
    expect(await readLocal(page, RULES_KEY)).toBeNull()
  })

  test('a failed save keeps the draft; Retry saves it @regression', async ({ team }) => {
    const page = await team.as('owner')
    await mockFlag(page, 'mock-fail:notification-rules-save')
    await page.goto(settingsPath(team.workspaceId, 'notifications'))
    await roleBox(page, 'A member leaves', 'Reviewer').check()
    await save(page).click()
    await expect(page.getByRole('alert').filter({ hasText: 'Couldn’t save' })).toBeVisible()
    await expect(roleBox(page, 'A member leaves', 'Reviewer')).toBeChecked()
    await clearMockFlag(page, 'mock-fail:notification-rules-save')
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  })

  test('saving freezes the form while the request runs @regression', async ({ team }) => {
    const page = await team.as('owner')
    await mockFlag(page, 'mock-delay:notification-rules-save', '1200')
    await page.goto(settingsPath(team.workspaceId, 'notifications'))
    await roleBox(page, 'A member leaves', 'Reviewer').check()
    await save(page).click()
    await expect(page.getByRole('status').filter({ hasText: 'Saving' })).toBeVisible()
    await expect(sendSwitch(page, 'A member leaves')).toBeDisabled()
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  })

  test('loading keeps the title and menu, then shows the rules @regression', async ({ team }) => {
    const page = await team.as('owner')
    await mockFlag(page, 'mock-delay:notification-rules', '800')
    await page.goto(settingsPath(team.workspaceId, 'notifications'))
    await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible()
    await expect(page.getByText('Loading notification rules')).toBeVisible()
    await expect(sectionLink(page, 'Notifications')).toBeVisible()
    await expect(group(page, 'A member joins')).toBeVisible()
  })

  test('a failed read shows Retry and no guessed values @regression', async ({ team }) => {
    const page = await team.as('owner')
    await mockFlag(page, 'mock-fail:notification-rules')
    await page.goto(settingsPath(team.workspaceId, 'notifications'))
    await expect(page.getByRole('alert')).toContainText('Couldn’t load the notification rules')
    await expect(page.getByRole('switch')).toHaveCount(0)
    await clearMockFlag(page, 'mock-fail:notification-rules')
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(group(page, 'A member joins')).toBeVisible()
  })

  test('no rules at all shows its own empty state @regression', async ({ team }) => {
    const page = await team.as('owner')
    await mockFlag(page, 'mock-empty:notification-rules')
    await page.goto(settingsPath(team.workspaceId, 'notifications'))
    await expect(page.getByText('No notification events to configure yet')).toBeVisible()
    await expect(save(page)).toHaveCount(0)
  })

  test('a forbidden read shows the no-permission state and no rules @regression', async ({ team }) => {
    const page = await team.as('owner')
    await mockFlag(page, 'mock-forbidden:notification-rules')
    await page.goto(settingsPath(team.workspaceId, 'notifications'))
    await expect(page.getByText('You don’t have permission to see these settings')).toBeVisible()
    await expect(page.getByRole('switch')).toHaveCount(0)
  })

  test('losing the Owner role mid-edit turns the screen read-only on Save @regression', async ({ team }) => {
    const page = await open(team)
    await roleBox(page, 'A member joins', 'Reviewer').check()
    await page.evaluate(() => {
      const key = 'policy-desk.mock-workspaces.v1'
      const data = JSON.parse(localStorage.getItem(key)!)
      data.members.find((member: { userId: string }) => member.userId === 'mock-e2e-admin').role = 'security_admin'
      localStorage.setItem(key, JSON.stringify(data))
    })
    await save(page).click()
    await expect(page.getByRole('alert')).toContainText('You can no longer change these rules')
    await expect(page.getByRole('switch')).toHaveCount(0)
    await expect(group(page, 'A member joins')).toContainText('Sent to Owner')
    await expect(group(page, 'A member joins')).not.toContainText('Reviewer')
    await expect(save(page)).toHaveCount(0)
  })

  test('leaving with unsaved edits asks first @regression', async ({ team }) => {
    const page = await open(team)
    await roleBox(page, 'A member joins', 'Reviewer').check()
    await sectionLink(page, 'General').click()
    const ask = page.getByRole('alertdialog')
    await expect(ask).toContainText('unsaved')
    await ask.getByRole('button', { name: 'Keep editing' }).click()
    await expect(roleBox(page, 'A member joins', 'Reviewer')).toBeChecked()
  })

  test('tooltips explain an event and a role column, from the keyboard @a11y', async ({ team }) => {
    const page = await open(team)
    await focusByKeyboard(page, group(page, 'GitHub sync fails').getByRole('button', { name: 'About GitHub sync fails' }))
    await expect(page.getByRole('tooltip').filter({ hasText: 'connected repository' })).toBeVisible()
    await focusByKeyboard(page, page.getByRole('button', { name: 'About the Security admin role' }))
    await expect(page.getByRole('tooltip').filter({ hasText: 'Manages policies' })).toBeVisible()
  })

  test('lists every rule in the approved order, with an On or Off word and icon for each @smoke', async ({ team }) => {
    const page = await open(team)
    const labels = await page.locator('.nfs-rules .nfs-event > span:first-child').allInnerTexts()
    expect(labels).toEqual(ruleEvents.map((item) => item.label))
    for (const item of ruleEvents) {
      const word = group(page, item.label).locator('.nfs-send-word')
      await expect(word).toHaveText(item.defaults.length ? 'On' : 'Off')
      await expect(word.locator('svg')).toHaveCount(1)
      await expect(word).toHaveAttribute('aria-hidden', 'true')
    }
  })

  test('the new rows follow the server roles: reviewers can get blocked scans but not approvals @regression', async ({ team }) => {
    const page = await open(team)
    const scan = 'A scan blocks a pull request'
    await expect(sendSwitch(page, scan)).toBeChecked()
    await expect(roleBox(page, scan, 'Owner')).toBeChecked()
    await expect(roleBox(page, scan, 'Security admin')).toBeChecked()
    await expect(roleBox(page, scan, 'Reviewer')).not.toBeChecked()
    await expect(roleBox(page, scan, 'Reviewer')).toBeEnabled()

    const approval = 'A policy waits for approval'
    await expect(sendSwitch(page, approval)).toBeChecked()
    await expect(roleBox(page, approval, 'Owner')).toBeChecked()
    await expect(roleBox(page, approval, 'Security admin')).toBeChecked()
    await expect(roleBox(page, approval, 'Reviewer')).toBeDisabled()
    await expect(group(page, approval)).toContainText('Not available for Reviewer')
  })

  test('turning a new row off keeps its roles, saves, and shows Off with its icon after a reload @regression', async ({ team }) => {
    const page = await open(team)
    const label = 'A scan blocks a pull request'
    await sendSwitch(page, label).uncheck()
    await expect(roleBox(page, label, 'Owner')).toBeChecked()
    await expect(roleBox(page, label, 'Security admin')).toBeChecked()
    await expect(roleBox(page, label, 'Security admin')).toBeDisabled()
    await expect(group(page, label).locator('.nfs-send-word')).toHaveText('Off')
    await save(page).click()
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
    const stored = await readLocal<Record<string, Record<string, { enabled: boolean; roles: string[] }>>>(page, RULES_KEY)
    expect(Object.values(stored)[0]['workspace.scan_blocked']).toEqual({ enabled: false, roles: ['owner', 'security_admin'] })
    await page.reload()
    await expect(sendSwitch(page, label)).not.toBeChecked()
    await expect(group(page, label).locator('.nfs-send-word')).toHaveText('Off')
    await expect(group(page, label).locator('.nfs-send-word svg')).toHaveCount(1)
  })

  for (const width of [1024, 1440]) {
    test(`at ${width}px the Send word clears the Owner box by at least 24px and headers line up @regression`, async ({ team }) => {
      const page = await team.as('owner')
      await page.setViewportSize({ width, height: 900 })
      await page.goto(settingsPath(team.workspaceId, 'notifications'))
      await expect(group(page, 'A scan blocks a pull request')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      const row = group(page, 'A scan blocks a pull request')
      const word = await row.locator('.nfs-send-word').boundingBox()
      const owner = await roleBox(page, 'A scan blocks a pull request', 'Owner').boundingBox()
      expect(owner!.x - (word!.x + word!.width)).toBeGreaterThanOrEqual(24)
      const headSend = await page.locator('.nfs-head-label').filter({ hasText: 'Send' }).boundingBox()
      const switchBox = await sendSwitch(page, 'A scan blocks a pull request').boundingBox()
      expect(Math.abs(headSend!.x - switchBox!.x)).toBeLessThanOrEqual(2)
      const headOwner = await page.locator('.nfs-head-role').filter({ hasText: 'Owner' }).boundingBox()
      expect(Math.abs(headOwner!.x - owner!.x)).toBeLessThanOrEqual(2)
    })
  }

  test('a locked role says why in a short tooltip from the keyboard @a11y', async ({ team }) => {
    const page = await open(team)
    const label = 'An invitation is answered'
    const trigger = group(page, label).getByRole('button', { name: `Why Security admin cannot get ${label}` })
    await focusByKeyboard(page, trigger)
    const tip = page.getByRole('tooltip').filter({ hasText: 'Only the Owner can get this notification.' })
    await expect.poll(() => tip.count()).toBeGreaterThan(0)
    await expect(tip.first()).toBeVisible()
    await page.keyboard.press('Escape')
    await expect.poll(() => tip.count()).toBe(0)
    await expect(group(page, label)).toContainText('Not available for Security admin')

    await focusByKeyboard(page, group(page, 'A policy waits for approval').getByRole('button', { name: 'Why Reviewer cannot get A policy waits for approval' }))
    await expect(page.getByRole('tooltip').filter({ hasText: 'Only the Owner and Security admin can get this notification.' })).toBeVisible()
  })

  for (const theme of ['light', 'dark'] as const) {
    test(`every control is named in ${theme} @a11y`, async ({ team }) => {
      const page = await team.as('owner')
      await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
      await page.goto(settingsPath(team.workspaceId, 'notifications'))
      await expect(group(page, 'A member joins')).toBeVisible()
      const unnamed = await page.locator('.ws-content').locator('button, input, [role="switch"]').evaluateAll((nodes) => nodes
        .filter((node) => (node as HTMLElement).offsetParent !== null)
        .filter((node) => {
          const element = node as HTMLInputElement
          return !(element.getAttribute('aria-label') || element.getAttribute('aria-labelledby') || element.labels?.length || element.textContent?.trim())
        }).map((node) => (node as HTMLElement).outerHTML.slice(0, 100)))
      expect(unnamed).toEqual([])
    })
  }
})

test.describe('Workspace settings > Notifications on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('no sideways scroll, role names repeat in each event, 44px rows, tap opens a tooltip @mobile', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId, 'notifications'))
    await expect(group(page, 'A member joins')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    const joins = group(page, 'A member joins')
    await expect(joins.getByText('Security admin', { exact: true })).toBeVisible()
    await expect(joins.getByText('Reviewer', { exact: true })).toBeVisible()
    const rows = await joins.locator('label').evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height))
    for (const height of rows) expect(height).toBeGreaterThanOrEqual(44)
    await joins.getByRole('button', { name: 'About A member joins' }).tap()
    await expect(page.getByRole('tooltip').filter({ hasText: 'Someone accepts an invitation' })).toBeVisible()
  })

  test('the new rows show On or Off with an icon and a locked role explains itself by tap @mobile', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId, 'notifications'))
    const scan = group(page, 'A scan blocks a pull request')
    await expect(scan).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await expect(scan.locator('.nfs-send-word')).toHaveText('On')
    await expect(scan.locator('.nfs-send-word svg')).toHaveCount(1)
    await expect(group(page, 'A policy is changed').locator('.nfs-send-word')).toHaveText('Off')
    await expect(scan.getByRole('button', { name: 'About A scan blocks a pull request' })).toBeVisible()
    await group(page, 'GitHub connection is lost').getByRole('button', { name: 'Why Reviewer cannot get GitHub connection is lost' }).tap()
    await expect(page.getByRole('tooltip').filter({ hasText: 'Only the Owner can get this notification.' })).toBeVisible()
  })
})
