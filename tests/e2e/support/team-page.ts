import type { Page } from '@playwright/test'
import { expect, type Mode, type Role, type StackTeam, type Team } from './fixtures'

const mockEmails: Record<Role, string> = { admin: 'alex@example.com', member: 'sam@example.com' }

export const emailOf = (team: Team, mode: Mode, role: Role) => mode === 'mock' ? mockEmails[role] : (team as StackTeam).people[role].email

export async function openTeam(team: Team, role: Role = 'admin') {
  const page = await team.as(role)
  await page.goto(`/${team.workspaceId}/team`)
  await expect(memberRows(page).first()).toBeVisible()
  return page
}

export const memberRows = (page: Page) => page.getByRole('list', { name: 'Workspace members' }).getByRole('listitem')
export const memberRow = (page: Page, email: string) => memberRows(page).filter({ hasText: email })
export const roleSelect = (page: Page, email: string) => page.getByRole('combobox', { name: `Role for ${email}` })

export async function openMemberMenu(page: Page, email: string) {
  await memberRow(page, email).getByRole('button', { name: /^Actions for / }).click()
  await expect(page.getByRole('menu')).toBeVisible()
}

export const joinCodesButton = (page: Page) => page.getByRole('button', { name: /^Join codes/ })
export const joinCodesPanel = (page: Page) => page.getByRole('dialog', { name: 'Join codes' })
