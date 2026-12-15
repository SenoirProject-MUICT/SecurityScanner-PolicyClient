import { horizontalOverflow, openSettings, reviewSwitch, turnOffDialog } from '../support/app'
import { expect, test } from '../support/fixtures'

test.describe('where it is', () => {
  test('workspace menu Settings → Policy review @smoke', async ({ team }) => {
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    await page.getByRole('button', { name: /^Workspace menu/ }).click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'General', level: 1 })).toBeVisible()
    await page.getByRole('navigation', { name: 'Workspace settings' }).getByRole('link', { name: 'Policy review' }).click()
    await expect(reviewSwitch(page)).toBeVisible()
  })
})

test.describe('default state', () => {
  test('a new workspace has policy review off @smoke', async ({ team }) => {
    const page = await team.as('admin')
    await openSettings(page, team)
    await expect(reviewSwitch(page)).not.toBeChecked()
    await expect(page.getByText('Saving a policy publishes it right away')).toBeVisible()
  })
})

test.describe('who can change it', () => {
  test('a reviewer who types the URL is turned away, not shown a read-only switch @a11y', async ({ team }) => {
    const page = await team.as('reviewer')
    await page.goto(`/${team.workspaceId}/workspace-management`)
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/?$`))
    await expect(page.getByText('Only the workspace owner can open this page')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Policy review' })).toHaveCount(0)
    await expect(reviewSwitch(page)).toHaveCount(0)
  })

  test('a security admin is turned away too, even to look @regression', async ({ team }) => {
    const page = await team.as('security_admin')
    await page.goto(`/${team.workspaceId}/workspace-management`)
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/?$`))
    await expect(page.getByText('Only the workspace owner can open this page')).toBeVisible()
    await expect(reviewSwitch(page)).toHaveCount(0)
  })

  test('a reviewer is turned away from the members route as well @regression', async ({ team }) => {
    const page = await team.as('reviewer')
    await page.goto(`/${team.workspaceId}/team`)
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/?$`))
    await expect(page.getByText('Only the workspace owner can open this page')).toBeVisible()
  })
})

test.describe('changing it by keyboard', () => {
  test('Space turns it on; Escape cancels turning it off; Enter confirms @a11y @smoke', async ({ team }) => {
    const page = await team.as('admin')
    await openSettings(page, team)
    await reviewSwitch(page).focus()
    await page.keyboard.press('Space')
    await expect(page.getByText('Policy review turned on')).toBeVisible()
    await expect(reviewSwitch(page)).toBeChecked()

    await page.keyboard.press('Space')
    await expect(turnOffDialog(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(turnOffDialog(page)).toBeHidden()
    await expect(reviewSwitch(page)).toBeFocused()
    await expect(reviewSwitch(page)).toBeChecked()

    await page.keyboard.press('Space')
    // Disabled until the waiting policies have been counted again.
    await expect(turnOffDialog(page).getByRole('button', { name: 'Turn off review' })).toBeEnabled()
    await turnOffDialog(page).getByRole('button', { name: 'Turn off review' }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByText('Policy review turned off')).toBeVisible()
    await expect(reviewSwitch(page)).not.toBeChecked()
    await openSettings(page, team)
    await expect(reviewSwitch(page)).not.toBeChecked()
  })
})

test.describe('turn-off confirmation', () => {
  test('says how many policies will return to draft @regression', async ({ team }) => {
    await team.setReview(true)
    await team.createPolicy('admin', 'Waiting')
    await team.reject(await team.createPolicy('admin', 'Turned down'), 'Needs an owner.')
    const page = await team.as('admin')
    await openSettings(page, team)
    await reviewSwitch(page).click()
    await expect(turnOffDialog(page)).toContainText('2 policies (1 waiting for approval and 1 rejected) will return to draft. Nothing is published automatically.')
  })

  test('says so when nothing is affected @regression', async ({ team }) => {
    await team.setReview(true)
    const page = await team.as('admin')
    await openSettings(page, team)
    await reviewSwitch(page).click()
    await expect(turnOffDialog(page)).toContainText('No policies are waiting for approval or rejected, so none will change.')
    await turnOffDialog(page).getByRole('button', { name: 'Keep review on' }).click()
    await expect(reviewSwitch(page)).toBeChecked()
  })
})

test.describe('small screens', () => {
  for (const theme of ['light', 'dark']) {
    test(`the setting and its confirmation fit at 360px, ${theme} theme @mobile`, async ({ team }) => {
      await team.setReview(true)
      const page = await team.as('admin')
      await page.evaluate((value) => localStorage.setItem('zentra-theme', value), theme)
      await openSettings(page, team)
      await expect(reviewSwitch(page)).toBeInViewport()
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
      await reviewSwitch(page).click()
      await expect(turnOffDialog(page).getByRole('button', { name: 'Turn off review' })).toBeInViewport()
      await expect(turnOffDialog(page).getByRole('button', { name: 'Keep review on' })).toBeInViewport()
    })
  }
})
