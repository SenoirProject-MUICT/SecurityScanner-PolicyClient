import { expect, type Page } from '@playwright/test'

/** The one code the mock accepts. Other codes the mock knows are named in apps/client/src/libs/setup/mock.ts. */
export const SETUP_CODE = 'ABCD-EFGH-JKMN-PQRS'

export type SetupSeed = {
  /** 'required' = setup open (default), 'unreachable' = GET /setup fails, 'done' = no wizard at all. */
  state?: 'required' | 'unreachable' | 'done'
  /** Accounts already exist on this install (verify-code says hasAccounts: true). */
  accounts?: boolean
  /** Sign-up answers "confirm your email" instead of signing in. */
  confirmEmail?: boolean
  /** A signed-in user at the start. */
  signedIn?: { id: string; name: string; email: string }
  /** How the mock's GitHub step behaves. */
  github?: 'ok' | 'server' | 'already' | 'fail'
}

/** Seeds the mock once per tab (a reload keeps what the app wrote since). Call before page.goto. */
export async function seedSetup(page: Page, seed: SetupSeed = {}) {
  await page.addInitScript((values) => {
    if (sessionStorage.getItem('e2e-setup-seeded')) return
    sessionStorage.setItem('e2e-setup-seeded', '1')
    localStorage.setItem('zentra.mock.setup', values.state ?? 'required')
    if (values.accounts) localStorage.setItem('zentra.mock.setup.accounts', '1')
    if (values.confirmEmail) localStorage.setItem('zentra.mock.auth.confirmEmail', '1')
    if (values.github) localStorage.setItem('zentra.mock.setup.github', values.github)
    if (values.signedIn) localStorage.setItem('policy-desk.mock-auth.v1', JSON.stringify({ ...values.signedIn, avatarUrl: null }))
  }, seed)
}

export async function openSetup(page: Page, seed: SetupSeed = {}, path = '/') {
  await seedSetup(page, seed)
  await page.goto(path)
}

export const codeField = (page: Page) => page.getByLabel('Setup code', { exact: true })
export const continueButton = (page: Page) => page.getByRole('button', { name: /^(Continue|Checking|Try again in )/ })

export async function enterSetupCode(page: Page, code = SETUP_CODE) {
  await codeField(page).fill(code)
  await continueButton(page).click()
}

export const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { name, level: 1 })

/** Step 2 with a new account, as the first person on a fresh install. */
export async function createOwner(page: Page, { name = 'Alex Morgan', email = 'alex@example.com', password = 'long-enough-1' } = {}) {
  await page.getByLabel('Your name').fill(name)
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Create account and continue' }).click()
}

export async function expectNoPermission(page: Page) {
  await expect(heading(page, "You don't have permission to view this page")).toBeVisible()
}

export async function finishRegistrationAndSkipEmail(page: Page) {
  await expect(heading(page, 'Who can register?')).toBeVisible()
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(heading(page, 'Connect email')).toBeVisible()
  await page.getByRole('button', { name: 'Skip for now' }).click()
  await page.getByRole('button', { name: 'Continue without email' }).click()
}
