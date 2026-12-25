import type { Page } from '@playwright/test'
import { openMockWorkspace } from './mock-workspace'

export const longName = 'legacy-regulatory-data-retention-exemption-2019-emea'

type SeedPolicy = { name: string; labels: string[]; status?: string }
/** What the server stores for a label besides its name. */
type Stored = Record<string, { color?: string; description?: string }>

/**
 * Opens the Labels page with a known library: one unused label, one on two policies and one that only exists on a
 * policy. `policies` replaces the two sample policies.
 */
export async function openLabels(page: Page, { labels = ['Compliance', 'Security'], policies, query = '', stored = {} }: { labels?: string[]; policies?: SeedPolicy[]; query?: string; stored?: Stored } = {}) {
  const { workspaceId, user } = await openMockWorkspace(page)
  const rows = policies ?? [{ name: 'Access control', labels: ['Security'] }, { name: 'Code review', labels: ['Security', longName] }]
  await page.evaluate(({ workspaceId, user, labels, rows, stored }) => {
    const now = new Date().toISOString()
    // Later labels are newer, so "Newest" has one right answer.
    localStorage.setItem('policy-desk.labels.v1', JSON.stringify(labels.map((name, index) => ({ id: `label-${index}`, workspaceId, name, ownerId: user.id, createdBy: user.name, createdAt: new Date(Date.UTC(2026, 8, 4 + index, 12)).toISOString(), ...stored[name] }))))
    // The mock gives a workspace with no labels a few to start with, unless its library was emptied.
    localStorage.setItem('policy-desk.labels.emptied.v1', JSON.stringify(labels.length ? [] : [workspaceId]))
    localStorage.setItem('policy-desk.policies.v2', JSON.stringify(rows.map((row, index) => ({ id: `p${index + 1}`, workspaceId, name: row.name, description: '', labels: row.labels, status: row.status ?? 'draft', effectiveFrom: null, effectiveUntil: null, ownerId: user.id, createdBy: user.name, createdAt: now, updatedAt: now, version: 1, submittedBy: null, submittedAt: null }))))
  }, { workspaceId, user, labels, rows, stored })
  await page.goto(`/${workspaceId}/labels${query}`)
  return { workspaceId, user, longName }
}

export const labelList = (page: Page) => page.getByRole('list', { name: 'Labels' })
export const labelItems = (page: Page) => labelList(page).getByRole('listitem')
/** The row of the list that opens this label. */
export const labelRow = (page: Page, name: string) => labelItems(page).filter({ has: page.getByText(name, { exact: true }) }).getByRole('button')
/** The right half: the open label, named by its heading. */
export const openLabel = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
export const labelHeading = (page: Page, name: string) => page.getByRole('heading', { level: 2, name, exact: true })
export const moreActions = (page: Page, name: string) => page.getByRole('button', { name: `More actions for ${name}`, exact: true })
export const editButton = (page: Page) => page.getByRole('button', { name: 'Edit', exact: true })
export const nameField = (page: Page) => page.getByRole('textbox', { name: 'Name' })
export const searchField = (page: Page) => page.getByRole('textbox', { name: 'Search labels' })
export const backButton = (page: Page) => page.getByRole('button', { name: 'Labels', exact: true })

/** The policies as the mock server keeps them. */
export const storedPolicies = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('policy-desk.policies.v2') ?? '[]') as { name: string; labels: string[]; status: string; version: number }[])
/** The "labels changed" lines of the policy history, as "policy: note". */
export const labelHistory = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem('policy-desk.approval-history.v1') ?? '[]') as { action: string; policyName: string; note: string }[])
  .filter((event) => event.action === 'labels_changed').map((event) => `${event.policyName}: ${event.note}`))
export async function openRowMenu(page: Page, name: string) {
  await labelRow(page, name).click({ button: 'right' })
}
