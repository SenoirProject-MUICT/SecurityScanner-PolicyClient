import type { Locator, Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { connectMockAccount, keptScan, openHistory } from '../support/disconnected-history'
import { expect, test } from '../support/fixtures'
import { seedReturnedScans } from '../support/returned-history'

test.skip(({ mode }) => mode !== 'mock', 'The history is seeded into the mock server.')

const reviewed = { review_id: 'kept-review-7', decision: 'safe' as const, severity: null, suggested_severity: 'low', risk_type_keys: [], assignee_id: null, decided_by: null, decided_at: '2026-10-02T09:00:00Z' }

/** Each option of the Show filter fits its box on one line, and the page does not scroll sideways. */
async function expectFilterFitsPhone(page: Page, options: RegExp[]) {
  const group = page.getByRole('group', { name: 'Show' })
  await expect(group).toBeVisible()
  const width = page.viewportSize()!.width
  const box = (await group.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(width)
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

  const buttons = group.getByRole('button')
  await expect(buttons).toHaveText(options)
  const list = await buttons.all()
  for (const button of list) await expectOneLineTarget(button)
  for (let index = 1; index < list.length; index++) {
    const previous = (await list[index - 1].boundingBox())!
    const current = (await list[index].boundingBox())!
    expect(current.x - (previous.x + previous.width), 'options touch each other with no space between them').toBeGreaterThanOrEqual(4)
  }
}

async function expectOneLineTarget(button: Locator) {
  const fit = await button.evaluate((el) => {
    const text = document.createRange()
    text.selectNodeContents(el)
    return { overflowX: el.scrollWidth - el.clientWidth, textHeight: text.getBoundingClientRect().height }
  })
  expect(fit.overflowX, 'label is clipped or runs past its option').toBeLessThanOrEqual(0)
  expect(fit.textHeight, 'label wraps onto a second line').toBeLessThan(30)
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44)
}

for (const width of [320, 375, 430]) {
  test.describe(`The Show filter at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } })

    test(`on a disconnected repository's history fits and has 44px targets @mobile`, async ({ team }) => {
      const page = await openHistory(team, 'owner')

      await expectFilterFitsPhone(page, [/^All\d+$/, /^Reviewed\d+$/, /^On hold\d+$/])
    })

    test(`on a connected repository's History tab fits and has 44px targets @mobile`, async ({ team }) => {
      const page = await team.as('owner')
      await connectMockAccount(page, team)
      const repositoryId = await seedReturnedScans(page, team.workspaceId, 'payments-api', [keptScan(7, '2026-10-01', { review: reviewed })])
      await page.goto(`/${team.workspaceId}/repositories/${repositoryId}?tab=history`)

      await expectFilterFitsPhone(page, [/^All\d+$/, /^Reviewed\d+$/, /^Open\d+$/])
    })
  })
}
