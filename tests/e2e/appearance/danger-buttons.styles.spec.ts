import type { Locator, Page } from '@playwright/test'
import { seedBanner } from '../support/banner-picture'
import { connectGithub } from '../support/code-review'
import { expect, test } from '../support/fixtures'
import { githubRegion } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { mockKeys } from '../support/mock-team'
import { makePicture, profileRegion } from '../support/profile-picture'
import { seedMock } from '../support/seed-mock'
import { joinCodesButton, joinCodesPanel } from '../support/team-page'
import { settingsPath } from '../workspace-settings/support'

test.skip(({ mode }) => mode !== 'mock', 'Uses seeded mock data for every screen.')

type Color = [number, number, number, number]

const MIN_CONTRAST = 4.5

function paintOf(locator: Locator) {
  return locator.evaluate((element) => {
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const context = canvas.getContext('2d', { willReadFrequently: true })!
    const read = (value: string): [number, number, number, number] => {
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = value
      context.fillRect(0, 0, 1, 1)
      const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data
      return [red, green, blue, alpha / 255]
    }
    const over = (top: [number, number, number, number], bottom: [number, number, number, number]): [number, number, number, number] => {
      const alpha = top[3] + bottom[3] * (1 - top[3])
      if (alpha === 0) return [0, 0, 0, 0]
      return [
        (top[0] * top[3] + bottom[0] * bottom[3] * (1 - top[3])) / alpha,
        (top[1] * top[3] + bottom[1] * bottom[3] * (1 - top[3])) / alpha,
        (top[2] * top[3] + bottom[2] * bottom[3] * (1 - top[3])) / alpha,
        alpha,
      ]
    }
    const style = getComputedStyle(element)
    // Walk up the DOM to composite translucent backgrounds onto the nearest opaque ancestor.
    let bg = read(style.backgroundColor)
    let node: HTMLElement | null = element.parentElement
    while (bg[3] < 0.999 && node) {
      bg = over(bg, read(getComputedStyle(node).backgroundColor))
      node = node.parentElement
    }
    if (bg[3] < 0.999) bg = over(bg, [255, 255, 255, 1])
    return {
      text: read(style.color),
      background: bg,
      border: read(style.borderTopColor),
      rawBg: read(style.backgroundColor),
    }
  })
}

function contrast(first: Color, second: Color) {
  const luminance = (color: Color) => {
    const [red, green, blue] = color.slice(0, 3).map((value) => {
      const srgb = value / 255
      return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue
  }
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a)
  return (lighter + 0.05) / (darker + 0.05)
}

function isReddish(color: Color) {
  return color[0] > color[1] + 15 && color[0] > color[2] + 15
}

async function waitForTransitions(locator: Locator) {
  await expect.poll(() =>
    locator.evaluate((element) => element.getAnimations({ subtree: false }).filter((animation) => animation.playState === 'running').length),
  ).toBe(0)
}

async function expectRedWithContrast(locator: Locator, label: string, { checkHover = true, checkFocus = true } = {}) {
  await expect(locator, `${label} visible`).toBeVisible()
  await waitForTransitions(locator)
  const idle = await paintOf(locator)
  expect(isReddish(idle.text) || isReddish(idle.rawBg), `${label} idle must be red (text=${idle.text.slice(0, 3).map(Math.round)}, bg=${idle.rawBg.slice(0, 3).map(Math.round)})`).toBe(true)
  expect(contrast(idle.text, idle.background), `${label} idle contrast`).toBeGreaterThanOrEqual(MIN_CONTRAST)

  if (checkHover) {
    await locator.hover()
    await waitForTransitions(locator)
    const hovered = await paintOf(locator)
    expect(isReddish(hovered.text) || isReddish(hovered.rawBg), `${label} hover must be red`).toBe(true)
    expect(contrast(hovered.text, hovered.background), `${label} hover contrast`).toBeGreaterThanOrEqual(MIN_CONTRAST)
  }

  if (checkFocus) {
    await locator.focus()
    await waitForTransitions(locator)
    const focused = await paintOf(locator)
    expect(isReddish(focused.text) || isReddish(focused.rawBg), `${label} focus must be red`).toBe(true)
    expect(contrast(focused.text, focused.background), `${label} focus contrast`).toBeGreaterThanOrEqual(MIN_CONTRAST)
  }
}

async function expectNeutral(locator: Locator, label: string) {
  await expect(locator, `${label} visible`).toBeVisible()
  await waitForTransitions(locator)
  const paint = await paintOf(locator)
  expect(isReddish(paint.text) || isReddish(paint.rawBg), `${label} must stay neutral`).toBe(false)
}

async function applyTheme(page: Page, theme: 'light' | 'dark') {
  await page.evaluate((value) => {
    localStorage.setItem('zentra-theme', value)
  }, theme)
  await page.reload()
  if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/)
  else await expect(page.locator('html')).not.toHaveClass(/\bdark\b/)
}

async function tokenRgb(page: Page, name: string) {
  return page.evaluate((token) => {
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const context = canvas.getContext('2d', { willReadFrequently: true })!
    context.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(token).trim()
    context.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
    return [r, g, b, a / 255] as [number, number, number, number]
  }, name)
}

async function seedAvatar(page: Page) {
  const url = `data:image/png;base64,${(await makePicture(page, { width: 256, height: 256 })).toString('base64')}`
  await page.evaluate(({ key, url }) => {
    const auth = JSON.parse(localStorage.getItem(key)!)
    auth.avatarUrl = url
    localStorage.setItem(key, JSON.stringify(auth))
  }, { key: mockKeys.auth, url })
  await page.reload()
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`danger buttons (${theme})`, () => {
    test(`GitHub Disconnect, Join code Revoke, and Risk type Remove buttons are red with >=4.5:1 contrast @a11y @regression`, async ({ team }) => {
      // 1. GitHub account: Disconnect…
      const page = await connectGithub(team)
      await applyTheme(page, theme)
      await page.goto(settingsPath(team.workspaceId, 'integrations'))
      await expectRedWithContrast(githubRegion(page).getByRole('button', { name: /^Disconnect / }), `Disconnect (${theme})`)

      // 2. Risk type: Remove (page row AND confirmation dialog)
      await page.goto(`/${team.workspaceId}/security-reviews/risk-types`)
      const removeRow = page.getByRole('list', { name: 'Risk types' }).getByRole('button', { name: /^Remove / }).first()
      await expectRedWithContrast(removeRow, `Risk type Remove row (${theme})`)
      await removeRow.click()
      const riskDialog = page.getByRole('alertdialog')
      await expect(riskDialog).toBeVisible()
      await expectNeutral(riskDialog.getByRole('button', { name: 'Keep it' }), `Risk type Keep it (${theme})`)
      await expectRedWithContrast(riskDialog.getByRole('button', { name: 'Remove', exact: true }), `Risk type Remove confirm (${theme})`)
      await riskDialog.getByRole('button', { name: 'Keep it' }).click()

      // 3. Join code: Revoke
      await page.goto(settingsPath(team.workspaceId, 'members'))
      await joinCodesButton(page).click()
      const panel = joinCodesPanel(page)
      await panel.getByRole('button', { name: 'Create join code' }).click()
      const activeList = panel.getByRole('list', { name: 'Active join codes' })
      await expect(activeList.getByText('New', { exact: true })).toBeVisible()
      await expectRedWithContrast(activeList.getByRole('button', { name: 'Revoke', exact: true }).first(), `Join code Revoke (${theme})`)
      await activeList.getByRole('button', { name: 'Revoke', exact: true }).first().click()
      const revokeConfirm = page.getByRole('alertdialog', { name: 'Revoke this join code?' })
      await expectNeutral(revokeConfirm.getByRole('button', { name: 'Cancel' }), `Join code Cancel (${theme})`)
      await expectRedWithContrast(revokeConfirm.getByRole('button', { name: 'Revoke code' }), `Join code Revoke confirm (${theme})`)
    })

    test(`Workspace banner Remove and Profile photo Remove are red with >=4.5:1 contrast @a11y @regression`, async ({ page }) => {
      const { workspaceId } = await openMockWorkspace(page, { theme })

      // 4. Workspace banner: Remove
      await seedBanner(page, workspaceId, 1200, 600)
      await page.goto(settingsPath(workspaceId, 'general'))
      await expectRedWithContrast(page.getByRole('region', { name: 'Banner' }).getByRole('button', { name: 'Remove', exact: true }), `Banner Remove (${theme})`)

      // 5. Profile photo: Remove
      await seedAvatar(page)
      await page.goto(`/${workspaceId}?settings=account`)
      await expectRedWithContrast(profileRegion(page).getByRole('button', { name: 'Remove', exact: true }), `Photo Remove (${theme})`)
    })

    test(`Linked repositories Unlink and PR Stop using this account are red with >=4.5:1 contrast @a11y @regression`, async ({ team }) => {
      // 6. Linked repositories: Unlink
      const page = await connectGithub(team)
      await applyTheme(page, theme)
      await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
      await page.getByRole('button', { name: 'Add repositories' }).click()
      const repoDialog = page.getByRole('dialog', { name: 'Choose repositories' })
      await expect(repoDialog).toBeVisible()
      await expectNeutral(repoDialog.getByRole('button', { name: 'Cancel' }), `Repositories Cancel (${theme})`)
      const firstCheckbox = repoDialog.getByRole('checkbox').first()
      await expect(firstCheckbox).toBeChecked()
      await firstCheckbox.uncheck()
      const unlinkButton = repoDialog.getByRole('button', { name: /^Unlink / })
      await expectRedWithContrast(unlinkButton, `Repositories Unlink (${theme})`)
      const unlinkMetrics = await unlinkButton.evaluate((element) => {
        const style = getComputedStyle(element)
        return { height: style.height, paddingLeft: style.paddingLeft, paddingRight: style.paddingRight, fontSize: style.fontSize, borderRadius: style.borderRadius }
      })
      // Re-check so Cancel closes cleanly, and check Link stays primary (not red) with identical dimensions.
      await firstCheckbox.check()
      const unlinkedCheckbox = repoDialog.getByRole('checkbox', { checked: false }).first()
      await unlinkedCheckbox.check()
      const linkButton = repoDialog.getByRole('button', { name: /^Link / })
      await expectNeutral(linkButton, `Repositories Link stays neutral (${theme})`)
      const linkMetrics = await linkButton.evaluate((element) => {
        const style = getComputedStyle(element)
        return { height: style.height, paddingLeft: style.paddingLeft, paddingRight: style.paddingRight, fontSize: style.fontSize, borderRadius: style.borderRadius }
      })
      expect(unlinkMetrics, `Unlink matches Link dimensions (${theme})`).toEqual(linkMetrics)
      await repoDialog.getByRole('button', { name: 'Cancel' }).click()

      // 7. Your GitHub account: Stop using this account
      await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
      await page.getByRole('link').filter({ hasText: 'infra-config' }).click()
      await page.getByRole('link').filter({ hasText: 'Rotate staging database credentials' }).click()
      await expect(page.getByRole('region', { name: 'Merge status' })).toBeVisible()
      await page.getByRole('button', { name: 'Authorize GitHub' }).click()
      await expectRedWithContrast(page.getByRole('button', { name: 'Stop using this account' }), `Stop using this account (${theme})`)
    })

    test(`Policy and Workspace delete confirmations share --danger-confirm-surface @regression`, async ({ page }) => {
      const seed = await seedMock(page, 'rich', { 'zentra-theme': theme })
      await page.goto(`/${seed.workspaceId}/policies`)
      const expectedBg = await tokenRgb(page, '--danger-confirm-surface')

      await page.getByRole('button', { name: /^More actions for/ }).first().click()
      await page.getByRole('menuitem', { name: /delete/i }).click()
      const policyConfirm = page.getByRole('alertdialog').getByRole('button', { name: 'Delete policy' })
      await expect(policyConfirm).toBeVisible()
      await waitForTransitions(policyConfirm)
      expect((await paintOf(policyConfirm)).rawBg, 'Delete policy uses --danger-confirm-surface').toEqual(expectedBg)
      await expectRedWithContrast(policyConfirm, `Delete policy confirm (${theme})`, { checkHover: true, checkFocus: false })
      await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()

      await page.goto(settingsPath(seed.workspaceId, 'danger'))
      const workspaceName = JSON.parse(seed.storage[mockKeys.workspaces]).workspaces[0].name as string
      await page.getByRole('button', { name: 'Delete workspace' }).click()
      const workspaceDialog = page.getByRole('alertdialog', { name: 'Delete workspace' })
      await workspaceDialog.getByLabel('Type the workspace name to confirm').fill(workspaceName)
      const wsConfirm = workspaceDialog.getByRole('button', { name: 'Delete workspace' })
      await expect(wsConfirm).toBeVisible()
      await waitForTransitions(wsConfirm)
      expect((await paintOf(wsConfirm)).rawBg, 'Delete workspace uses --danger-confirm-surface').toEqual(expectedBg)
      await expectRedWithContrast(wsConfirm, `Delete workspace confirm (${theme})`, { checkHover: true, checkFocus: false })
    })
  })
}

test('Risk type Remove and GitHub Disconnect are red with >=4.5:1 contrast on a phone @mobile @a11y @regression', async ({ team }) => {
  const page = await connectGithub(team)
  await page.goto(settingsPath(team.workspaceId, 'integrations'))
  const disconnect = githubRegion(page).getByRole('button', { name: /^Disconnect / })
  await expectRedWithContrast(disconnect, 'Disconnect (mobile)', { checkHover: false })
  expect((await disconnect.boundingBox())!.height).toBeGreaterThanOrEqual(44)

  await page.goto(`/${team.workspaceId}/security-reviews/risk-types`)
  const remove = page.getByRole('list', { name: 'Risk types' }).getByRole('button', { name: /^Remove / }).first()
  await expectRedWithContrast(remove, 'Risk type Remove (mobile)', { checkHover: false })
  expect((await remove.boundingBox())!.height).toBeGreaterThanOrEqual(44)
})
