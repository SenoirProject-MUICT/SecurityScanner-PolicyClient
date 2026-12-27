import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import { setMockPolicy } from '../support/policy-detail'

const rowOf = (page: Parameters<typeof openPolicies>[0], name: string) =>
  page.getByRole('link', { name, exact: true })

test.describe('policy preview keyboard and navigation', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('eye button shows on hover and keyboard focus, Space previews, Enter and click open page @smoke @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Access reviews every quarter', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, id, { description: 'Review access each quarter.' })
    await openPolicies(page, team)

    const row = rowOf(page, 'Access reviews every quarter')
    const eye = row.getByRole('button', { name: 'Preview Access reviews every quarter' })
    const actions = row.locator('.policy-entry-actions')

    // Hidden until hover or focus-within.
    await expect(actions).toHaveCSS('opacity', '0')
    await row.hover()
    await expect(actions).toHaveCSS('opacity', '1')
    await expect(eye).toBeVisible()

    // Move mouse away and focus row with keyboard — actions reveal on focus-within.
    await page.mouse.move(0, 0)
    await expect(actions).toHaveCSS('opacity', '0')
    await row.focus()
    await expect(actions).toHaveCSS('opacity', '1')

    // Space opens preview sheet without navigating.
    const listUrl = page.url()
    await page.keyboard.press('Space')
    const dialog = page.getByRole('dialog', { name: 'Preview' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('heading', { name: 'Access reviews every quarter' })).toBeVisible()
    await expect(dialog).toContainText('Review access each quarter.')
    await expect(dialog).toContainText('1 of 1')
    await expect(page).toHaveURL(listUrl)

    // Escape closes and returns focus to the same row.
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(row).toBeFocused()

    // Enter still opens the full page.
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/policies/${id}$`))

    // Clicking the row still opens the full page.
    await openPolicies(page, team)
    await rowOf(page, 'Access reviews every quarter').click()
    await expect(page).toHaveURL(new RegExp(`/policies/${id}$`))
  })

  test('arrow keys and buttons step through policies, stay open, reset scroll, and Page/Home/End scroll long text @regression', async ({ team }) => {
    await team.setReview(false)
    const longParagraph = 'Every quarter, the owner of each production system lists everyone who has access and asks their manager one question: does this person still need it?'
    const longText = Array.from({ length: 24 }, (_, i) => `Paragraph ${i + 1}\n${longParagraph}`).join('\n\n')

    const id1 = await team.createPolicy('admin', 'First policy', 'publish')
    const id2 = await team.createPolicy('admin', 'Second policy', 'publish')
    const id3 = await team.createPolicy('admin', 'Third policy', 'publish')
    const page = await team.as('admin')

    await page.evaluate(([key, ids, body]) => {
      const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string }[]
      const now = Date.now()
      localStorage.setItem(key as string, JSON.stringify(policies.map((p) => {
        if (p.id === ids[0]) return { ...p, description: body, updatedAt: new Date(now).toISOString() }
        if (p.id === ids[1]) return { ...p, description: body, updatedAt: new Date(now - 60_000).toISOString() }
        if (p.id === ids[2]) return { ...p, description: 'Short third policy body.', updatedAt: new Date(now - 120_000).toISOString() }
        return p
      })))
    }, [mockKeys.policies, [id1, id2, id3], longText] as const)

    await openPolicies(page, team)
    await rowOf(page, 'First policy').hover()
    await rowOf(page, 'First policy').getByRole('button', { name: 'Preview First policy' }).click()

    const dialog = page.getByRole('dialog', { name: 'Preview' })
    const scrollArea = dialog.locator('.pv-scroll')
    const prevBtn = dialog.getByRole('button', { name: 'Previous policy' })
    const nextBtn = dialog.getByRole('button', { name: 'Next policy' })

    await expect(dialog).toContainText('1 of 3')
    await expect(prevBtn).toBeDisabled()
    await expect(nextBtn).toBeEnabled()

    // PageDown / End / PageUp / Home scroll the policy text.
    await page.keyboard.press('PageDown')
    await expect.poll(() => scrollArea.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    await page.keyboard.press('End')
    await expect.poll(() => scrollArea.evaluate((el) => Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight - 2)).toBe(true)
    const maxScroll = await scrollArea.evaluate((el) => el.scrollTop)
    await page.keyboard.press('PageUp')
    await expect.poll(() => scrollArea.evaluate((el) => el.scrollTop)).toBeLessThan(maxScroll)
    await page.keyboard.press('Home')
    await expect.poll(() => scrollArea.evaluate((el) => el.scrollTop)).toBe(0)

    // Scroll down then press ArrowDown — sheet stays open, moves to Second policy, and scroll resets to top.
    await page.keyboard.press('End')
    await expect.poll(() => scrollArea.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    await page.keyboard.press('ArrowDown')
    await expect(dialog.getByRole('heading', { name: 'Second policy' })).toBeVisible()
    await expect(dialog).toContainText('2 of 3')
    await expect.poll(() => scrollArea.evaluate((el) => el.scrollTop)).toBe(0)

    // Rapid arrow key presses land on the right policy and never mix title and body.
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowDown')
    await expect(dialog.getByRole('heading', { name: 'Third policy' })).toBeVisible()
    await expect(dialog).toContainText('Short third policy body.')
    await expect(dialog).not.toContainText('Paragraph 1')
    await expect(dialog).toContainText('3 of 3')
    await expect(nextBtn).toBeDisabled()

    // Buttons also step back and forth.
    await prevBtn.click()
    await expect(dialog.getByRole('heading', { name: 'Second policy' })).toBeVisible()
    await expect(dialog).toContainText('2 of 3')

    // Close button returns focus to the last viewed row? Actually to the row that opened preview OR current row.
    await dialog.getByRole('button', { name: 'Close preview' }).click()
    await expect(dialog).toBeHidden()
    await expect(rowOf(page, 'First policy')).toBeFocused()

    // Reopen and close by clicking beside the sheet (overlay backdrop).
    await rowOf(page, 'First policy').getByRole('button', { name: 'Preview First policy' }).click()
    await expect(dialog).toBeVisible()
    await page.mouse.click(120, 300)
    await expect(dialog).toBeHidden()
    await expect(rowOf(page, 'First policy')).toBeFocused()
  })

  test('ignores a slow background refresh from a previous policy after rapid arrow presses @regression', async ({ team }) => {
    await team.setReview(false)
    const id1 = await team.createPolicy('admin', 'Alpha policy', 'publish')
    const id2 = await team.createPolicy('admin', 'Beta policy', 'publish')
    const page = await team.as('admin')
    await page.evaluate(([key, firstId, secondId]) => {
      const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string }[]
      const now = Date.now()
      localStorage.setItem(key as string, JSON.stringify(policies.map((p) => {
        if (p.id === firstId) return { ...p, description: 'Alpha text only.', updatedAt: new Date(now).toISOString() }
        if (p.id === secondId) return { ...p, description: 'Beta text only.', updatedAt: new Date(now - 60_000).toISOString() }
        return p
      })))
    }, [mockKeys.policies, id1, id2] as const)
    await openPolicies(page, team)

    await page.evaluate(() => sessionStorage.setItem('mock-delay:policies', '600'))
    await rowOf(page, 'Alpha policy').focus()
    await page.keyboard.press('Space')
    const dialog = page.getByRole('dialog', { name: 'Preview' })
    await expect(dialog).toBeVisible()
    // Wait until focus moves inside the dialog before stepping while Alpha's 600ms refresh is still in flight.
    await expect(dialog.locator(':focus')).toBeVisible()
    await page.keyboard.press('ArrowDown')
    await expect(dialog.getByRole('heading', { name: 'Beta policy' })).toBeVisible()
    await expect(dialog).toContainText('Beta text only.')
    await expect(dialog).not.toContainText('Alpha text only.')

    // Wait for the delayed refresh to finish and verify Beta stays clean.
    await page.waitForTimeout(800)
    await expect(dialog.getByRole('heading', { name: 'Beta policy' })).toBeVisible()
    await expect(dialog).toContainText('Beta text only.')
    await expect(dialog).not.toContainText('Alpha text only.')
  })

  test('moving fast through policies with arrow keys triggers only one debounced refresh @regression', async ({ team }) => {
    await team.setReview(false)
    const ids = [
      await team.createPolicy('admin', 'Step one', 'publish'),
      await team.createPolicy('admin', 'Step two', 'publish'),
      await team.createPolicy('admin', 'Step three', 'publish'),
      await team.createPolicy('admin', 'Step four', 'publish'),
    ]
    const page = await team.as('admin')
    await page.evaluate(([key, policyIds]) => {
      const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string }[]
      const now = Date.now()
      localStorage.setItem(key as string, JSON.stringify(policies.map((p) => {
        const idx = (policyIds as string[]).indexOf(p.id)
        return idx >= 0 ? { ...p, updatedAt: new Date(now - idx * 60_000).toISOString() } : p
      })))
    }, [mockKeys.policies, ids] as const)
    await openPolicies(page, team)

    const callsAtOpen = await page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policies') ?? '0'))
    await rowOf(page, 'Step one').focus()
    await page.keyboard.press('Space')
    const dialog = page.getByRole('dialog', { name: 'Preview' })
    await expect(dialog).toBeVisible()
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policies') ?? '0'))).toBeGreaterThan(callsAtOpen)
    await page.waitForTimeout(150)

    const callsBeforeArrows = await page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policies') ?? '0'))
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await expect(dialog.getByRole('heading', { name: 'Step four' })).toBeVisible()
    await page.waitForTimeout(500)
    expect(await page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policies') ?? '0')) - callsBeforeArrows).toBe(1)
  })

  test('reviewer gets the eye button on the row without switch or Edit @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Reviewer readable policy', 'publish')
    const page = await team.as('reviewer')
    await setMockPolicy(page, id, { description: 'Visible to reviewers in preview.' })
    await openPolicies(page, team)

    const row = rowOf(page, 'Reviewer readable policy')
    await row.hover()
    const eye = row.getByRole('button', { name: 'Preview Reviewer readable policy' })
    await expect(eye).toBeVisible()
    await expect(row.getByRole('button', { name: /^Edit / })).toHaveCount(0)
    await expect(page.getByRole('switch')).toHaveCount(0)

    await eye.click()
    const dialog = page.getByRole('dialog', { name: 'Preview' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('Visible to reviewers in preview.')
    await expect(dialog.getByRole('switch')).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Edit' })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Open policy' })).toBeVisible()
  })
})
