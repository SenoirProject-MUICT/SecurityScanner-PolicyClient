import type { Page } from '@playwright/test'
import { expect as baseExpect, uniqueId, type Mode } from './fixtures'
import { mockKeys } from './mock-team'
import { apiSignUp, apiWorkspaceAction, signIn } from './stack-team'

// First-run screens make several API calls in a row, which can take longer than the 5s default
// on a busy machine.
export const expect = baseExpect.configure({ timeout: 40_000 })

/** Sign-up, workspace setup and join helpers. Those that go through the UI work in both data modes. */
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
  await page.getByRole('button', { name: /^Account menu/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(heading(page, 'Welcome back')).toBeVisible()
}

/** An admin's new workspace with a join code, left signed out. */
export async function workspaceWithJoinCode(page: Page) {
  await signUp(page, newPerson('Avery Admin'))
  const workspaceId = await createFirstWorkspace(page)
  await page.goto(`/${workspaceId}/workspace-management?section=members`)
  await page.getByRole('button', { name: /^Join codes/ }).click()
  await button(page, 'Create join code').click()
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
      if (headings.some((item) => item.textContent === 'Workspaces')) (window as { sawPicker?: boolean }).sawPicker = true
    }).observe(document, { subtree: true, childList: true })
  })
}
export const pickerWasShown = (page: Page) => page.evaluate(() => Boolean((window as { sawPicker?: boolean }).sawPicker))

// Preconditions, set up behind the UI. Use these unless the form being skipped is what is under test.

type Account = { userId: string; token?: string; session?: unknown; person: Person }

/** The same hash the mock client uses for its user ids and join codes. */
const mockHash = (value: string) => {
  let hash = 2166136261
  for (const character of value) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619)
  return (hash >>> 0).toString(36)
}

/** Nobody is signed in afterwards. The page must be on the app, as the mock client stores data in it. */
async function createAccount(mode: Mode, person: Person): Promise<Account> {
  if (mode === 'mock') return { userId: `mock-${mockHash(person.email)}`, person }
  const { id, token, session } = await apiSignUp(person.name, person.email, person.password)
  return { userId: id, token, session, person }
}

async function createWorkspace(page: Page, mode: Mode, account: Account, name: string): Promise<string> {
  if (mode === 'stack') return (await apiWorkspaceAction(account.token!, { action: 'create-workspace', name })).workspace.workspaceId
  const workspaceId = `mock-workspace-${uniqueId()}`
  const now = new Date().toISOString()
  await page.evaluate(({ key, workspace, member }) => {
    const data = JSON.parse(localStorage.getItem(key) ?? '{"workspaces":[],"members":[],"joinCodes":[]}')
    data.workspaces.push(workspace)
    data.members.push(member)
    localStorage.setItem(key, JSON.stringify(data))
  }, {
    key: mockKeys.workspaces,
    workspace: { id: workspaceId, name, createdAt: now },
    member: { id: `mock-membership-${uniqueId()}`, workspaceId, userId: account.userId, email: account.person.email, name: account.person.name, role: 'owner', status: 'active', isDefault: true, createdAt: now },
  })
  return workspaceId
}

async function signInBrowser(page: Page, mode: Mode, { session, userId, person }: Account) {
  if (mode === 'stack') return signIn(page, session)
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [mockKeys.auth, JSON.stringify({ id: userId, name: person.name, email: person.email })] as const)
}

/** A new user on the first-run setup screen. */
export async function startSignedIn(page: Page, mode: Mode, person = newPerson()) {
  await page.goto('/login')
  await signInBrowser(page, mode, await createAccount(mode, person))
  await page.goto('/')
  await expect(heading(page, 'Set up your workspace')).toBeVisible()
  return person
}

/** A new admin on the Overview of their new, empty workspace. Returns its id. */
export async function startInWorkspace(page: Page, mode: Mode, name = 'Acme Security', person = newPerson()) {
  await page.goto('/login')
  const account = await createAccount(mode, person)
  const workspaceId = await createWorkspace(page, mode, account, name)
  await signInBrowser(page, mode, account)
  await page.goto(`/${workspaceId}`)
  await expect(gettingStarted(page)).toBeVisible()
  return workspaceId
}

/** An existing account that owns a workspace, with nobody signed in and the login page open. */
export async function existingAccount(page: Page, mode: Mode, { workspace }: { workspace?: string } = {}, person = newPerson()) {
  await page.goto('/login')
  const account = await createAccount(mode, person)
  if (workspace) await createWorkspace(page, mode, account, workspace)
  return person
}

/** Another admin's workspace with a join code, with nobody signed in. */
export async function seedWorkspaceWithJoinCode(page: Page, mode: Mode) {
  await page.goto('/login')
  const admin = await createAccount(mode, newPerson('Avery Admin'))
  const workspaceId = await createWorkspace(page, mode, admin, 'Acme Security')
  if (mode === 'stack') {
    const { joinCode } = await apiWorkspaceAction(admin.token!, { action: 'create-join-code', workspaceId, expiresInDays: 1 })
    return { workspaceId, code: joinCode.code as string }
  }
  // Real codes are PD- and six groups of four hex digits; the join form checks that shape before it sends anything.
  const code = `PD-${(uniqueId() + uniqueId() + uniqueId()).toUpperCase().match(/.{4}/g)!.join('-')}`
  const now = new Date()
  await page.evaluate(({ key, joinCode }) => {
    const data = JSON.parse(localStorage.getItem(key)!)
    data.joinCodes.push(joinCode)
    localStorage.setItem(key, JSON.stringify(data))
  }, {
    key: mockKeys.workspaces,
    joinCode: { id: `mock-join-code-${uniqueId()}`, workspaceId, codeHash: mockHash(code), code, createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + 86_400_000).toISOString(), revokedAt: null, codeAvailable: true },
  })
  return { workspaceId, code }
}

/** On the workspaces page: the one "Add workspace" button, then what to add. */
export async function addWorkspace(page: Page, kind: 'create' | 'join') {
  await page.getByRole('button', { name: 'Add workspace' }).click()
  await page.getByRole('menuitem', { name: kind === 'create' ? /^Create workspace/ : /^Join with code/ }).click()
}
