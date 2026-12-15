import type { Page } from '@playwright/test'
import { expect, personaOf, type Mode, type Persona, type StackTeam, type Team } from './fixtures'

const mockEmails: Record<Persona, string> = { admin: 'alex@example.com', owner: 'alex@example.com', security_admin: 'riley@example.com', member: 'sam@example.com', reviewer: 'sam@example.com' }

export const emailOf = (team: Team, mode: Mode, persona: Persona) => mode === 'mock' ? mockEmails[persona] : (team as StackTeam).people[personaOf(persona)].email

export async function openTeam(team: Team, persona: Persona = 'admin') {
  const page = await team.as(persona)
  await page.goto(`/${team.workspaceId}/workspace-management?section=members`)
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
