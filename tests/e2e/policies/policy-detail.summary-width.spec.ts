import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'

const summary = 'We protect customer data by keeping access limited to the people who need it, reviewing every change, and recording what happened. '.repeat(7)

async function setDescription(page: Page, id: string, description: string) {
  await page.evaluate(([key, policyId, text]) => {
    const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string }[]
    localStorage.setItem(key as string, JSON.stringify(policies.map((policy) => policy.id === policyId ? { ...policy, description: text } : policy)))
  }, [mockKeys.policies, id, description] as const)
}

/** Counts the characters that share each rendered line of a text node. */
async function charactersPerLine(page: Page) {
  return page.locator('.policy-text-body').evaluate((element) => {
    const node = element.firstChild
    if (!node || node.nodeType !== Node.TEXT_NODE) throw new Error('The summary has no text node')
    const text = node.textContent ?? ''
    const range = document.createRange()
    const lineTops: number[] = []
    const counts: number[] = []
    for (let index = 0; index < text.length; index++) {
      range.setStart(node, index)
      range.setEnd(node, index + 1)
      const top = Math.round(range.getBoundingClientRect().top)
      const line = lineTops.findIndex((candidate) => Math.abs(candidate - top) <= 1)
      if (line === -1) {
        lineTops.push(top)
        counts.push(1)
      } else {
        counts[line] += 1
      }
    }
    return counts
  })
}

test.describe('policy summary line length', () => {
  test.skip(({ mode }) => mode !== 'mock', 'Seeds a long summary in the mock client')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('keeps the summary at a readable 65 to 75 characters per line @regression', async ({ team }) => {
    const id = await team.createPolicy('admin', 'Summary width', 'draft')
    const page = await team.as('admin')
    await setDescription(page, id, summary)
    await page.goto(`/${team.workspaceId}/policies/${id}`)
    await expect(page.locator('.policy-text-body')).toContainText('We protect customer data')
    await page.getByRole('button', { name: 'Read the rest' }).click()

    const lines = await charactersPerLine(page)
    const longest = Math.max(...lines)
    expect(longest, `lines: ${lines.join(', ')}`).toBeGreaterThanOrEqual(65)
    expect(longest, `lines: ${lines.join(', ')}`).toBeLessThanOrEqual(75)
  })
})
