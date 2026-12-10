import type { Page } from '@playwright/test'
import { openMockWorkspace } from './mock-workspace'

const longName = 'legacy-regulatory-data-retention-exemption-2019-emea'

/** Opens the Labels page with a known library: one unused label, one on two policies and one that only exists on a policy. */
export async function openLabels(page: Page, { labels = ['Compliance', 'Security'] }: { labels?: string[] } = {}) {
  const { workspaceId, user } = await openMockWorkspace(page)
  await page.evaluate(({ workspaceId, user, labels, longName }) => {
    const now = new Date().toISOString()
    localStorage.setItem('policy-desk.labels.v1', JSON.stringify(labels.map((name, index) => ({ id: `label-${index}`, workspaceId, name, ownerId: user.id, createdBy: user.name, createdAt: now }))))
    const policy = (id: string, name: string, tags: string[]) => ({ id, workspaceId, name, description: '', labels: tags, status: 'draft', effectiveFrom: null, effectiveUntil: null, ownerId: user.id, createdBy: user.name, createdAt: now, updatedAt: now, version: 1, submittedBy: null, submittedAt: null })
    localStorage.setItem('policy-desk.policies.v2', JSON.stringify([policy('p1', 'Access control', ['Security']), policy('p2', 'Code review', ['Security', longName])]))
  }, { workspaceId, user, labels, longName })
  await page.goto(`/${workspaceId}/labels`)
  return { workspaceId, user, longName }
}

export const labelRow = (page: Page, name: string) => page.getByRole('row').filter({ has: page.getByRole('button', { name: `Rename ${name}`, exact: true }) })
export const rowMenu = (page: Page, name: string) => page.getByRole('button', { name: `Actions for ${name}`, exact: true })
export const nameField = (page: Page) => page.getByRole('textbox', { name: 'Label name' })
