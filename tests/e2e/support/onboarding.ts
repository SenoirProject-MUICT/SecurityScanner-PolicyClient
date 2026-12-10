import type { Page } from '@playwright/test'
import { expect as baseExpect, uniqueId } from './fixtures'

// Mock mode adds 500ms to every call and the dev server compiles pages on first visit,
// so first-run screens can take far longer than the 5s default on a busy machine.
export const expect = baseExpect.configure({ timeout: 40_000 })

/** Sign-up, workspace setup and join helpers. They go through the UI, so they work in both data modes. */
export type Person = { name: string; email: string; password: string }

export function newPerson(name = 'Jordan Rivera'): Person {
  return { name, email: `e2e-${uniqueId()}@example.com`, password: 'verify-password-123' }
}

export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
export const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })
export const gettingStarted = (page: Page) => page.getByRole('region', { name: 'Getting started' })
export const createOption = (page: Page) => page.getByRole('button', { name: /^Create a workspace/ })
export const joinOption = (page: Page) => page.getByRole('button', { name: /^Join with a code/ })
export const workspaceIdFrom = (page: Page) => new URL(page.url()).pathname.split('/')[1]

export async function fillSignUp(page: Page, person: Person) {
  await page.getByLabel('Your name').fill(person.name)
  await page.getByLabel('Email address').fill(person.email)
  await page.getByLabel('Password').fill(person.password)
}

/** From the login page to the first-run setup screen. */
export async function signUp(page: Page, person = newPerson()) {
  await page.goto('/login')
  await button(page, 'Create an account').click()
  await fillSignUp(page, person)
  await button(page, 'Create account').click()
  await expect(heading(page, 'Set up your workspace')).toBeVisible()
  return person
}

/** From the setup screen into a new workspace. Returns its id. */
export async function createFirstWorkspace(page: Page, name = 'Acme Security') {
  await createOption(page).click()
  await page.getByLabel('Workspace name').fill(name)
  await button(page, 'Create workspace').click()
  await expect(gettingStarted(page)).toBeVisible()
  return workspaceIdFrom(page)
}

export async function signOutFromApp(page: Page) {
  await page.getByLabel('Open profile menu').click()
  await button(page, 'Sign out').click()
  await expect(heading(page, 'Welcome back')).toBeVisible()
}

/** An admin's new workspace with a join code, left signed out. */
export async function workspaceWithJoinCode(page: Page) {
  await signUp(page, newPerson('Avery Admin'))
  const workspaceId = await createFirstWorkspace(page)
  await page.goto(`/${workspaceId}/team`)
  await button(page, 'Create join code').click()
  await button(page, 'Create code').click()
  const shown = page.getByRole('dialog').getByText(/PD-[0-9A-F]{4}(-[0-9A-F]{4})+/).first()
  const code = (await shown.innerText()).match(/PD-[0-9A-F-]+/)![0]
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  await signOutFromApp(page)
  return { workspaceId, code }
}

/**
 * Notes whether the workspace picker was ever rendered, however briefly. Call before the
 * first navigation, then read pickerWasShown() after the step under test.
 */
export async function watchForPicker(page: Page) {
  await page.addInitScript(() => {
    new MutationObserver(() => {
      const headings = Array.from(document.querySelectorAll('h1'))
      if (headings.some((item) => item.textContent === 'Choose a workspace')) (window as { sawPicker?: boolean }).sawPicker = true
    }).observe(document, { subtree: true, childList: true })
  })
}
export const pickerWasShown = (page: Page) => page.evaluate(() => Boolean((window as { sawPicker?: boolean }).sawPicker))
