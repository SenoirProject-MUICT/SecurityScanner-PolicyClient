import { expect, type Page } from '@playwright/test'
import { test as base, uniqueId, type StackTeam } from './fixtures'
import { readStack } from './env'
import { api, sql } from './stack'

export { expect } from '@playwright/test'

/** The GitHub user every authorization on the fake GitHub signs in as. */
export const githubLogin = 'mona-reviewer'

export type FakeCheck =
  | { kind: 'run'; name: string; workflow: string; status: 'QUEUED' | 'IN_PROGRESS' | 'COMPLETED'; conclusion: string | null; required: boolean; seconds: number; title?: string; summary?: string; text?: string }
  | { kind: 'status'; name: string; state: string; description: string; required: boolean }

type Repository = 'web-app' | 'api-service'

/** A "completed, successful, required" check run, to override as a test needs. */
export const checkRun = (name: string, set: Partial<Extract<FakeCheck, { kind: 'run' }>> = {}): FakeCheck =>
  ({ kind: 'run', name, workflow: 'CI', status: 'COMPLETED', conclusion: 'SUCCESS', required: true, seconds: 60, ...set })

/**
 * Writes only ever go to the local fake GitHub started by the verify skill's up.sh. This refuses to
 * run against anything else, so a test can never merge or close a real pull request.
 */
export async function control<T = any>(route: string, body: unknown = {}): Promise<T> {
  const stack = readStack()
  if (stack?.VERIFY_GITHUB !== 'fake') throw new Error('Pull request tests need the verify stack with VERIFY_GITHUB=fake.')
  const response = await fetch(`${stack.VERIFY_GITHUB_URL}/_control/${route}`, { method: 'POST', body: JSON.stringify(body) })
  if (!response.ok) throw new Error(`fake GitHub ${route} failed: ${response.status}`)
  return response.json() as Promise<T>
}

/**
 * A workspace connected to a fake GitHub account of its own, with these open pull requests:
 * web-app #12 (a required check running), #14 (draft), #15 (a required check failing), and
 * api-service #7 (passing).
 */
export type Github = Awaited<ReturnType<typeof connectGithub>>

async function connectGithub(team: StackTeam, page: Page) {
  const login = `e2e-${uniqueId()}`
  const query = `workspace_id=${team.workspaceId}`
  const token = team.people.admin.token
  await control('add-account', { login })
  const install = await api('GET', `/integrations/github/install-url?${query}&new_account=true`, token)
  await page.goto(install.body.url)
  await page.getByRole('button', { name: `Install on ${login}`, exact: true }).click()
  await page.waitForURL((url) => url.pathname.startsWith(`/${team.workspaceId}/`))

  type Repo = { id: string; name: string; syncStatus: string }
  let repositories: Repo[] = []
  await expect.poll(async () => {
    const connections = await api('GET', `/repository-connections?${query}`, token)
    repositories = connections.body[0]?.repositories ?? []
    return ['web-app', 'api-service'].map((name) => repositories.find((repo) => repo.name === name)?.syncStatus)
  }, { message: 'repositories are imported', timeout: 60_000 }).toEqual(['succeeded', 'succeeded'])

  const requests: { id: string; number: number; repositoryId: string }[] = (await api('GET', `/review-requests?${query}&state=all`, token)).body
  const repositoryPath = (name: Repository) => `/${team.workspaceId}/repositories/${repositories.find((repo) => repo.name === name)!.id}`
  const request = (number: number) => requests.find((item) => item.number === number)!

  return {
    login,
    repositoryPath,
    requestId: (number: number) => request(number).id,
    path: (number: number) => `/${team.workspaceId}/repositories/${request(number).repositoryId}/${request(number).id}`,
    /** Changes a pull request "on GitHub". */
    pull: (number: number, set: Record<string, unknown>, repository: Repository = 'web-app') => control('pull', { account: login, repository, number, set }),
    /** Changes what GitHub allows for this account: userPermission, methods, refuseWith, permissions. */
    configure: (set: Record<string, unknown>) => control('installation', { account: login, set }),
    revokeAuthorization: () => control('revoke-user-tokens', { account: login }),
    webhook: (event: string, number: number, repository: Repository, action?: string) => control<{ body: { status: string } }>('webhook', { account: login, repository, number, event, action }),
    /** Everything GitHub was asked to change on this account. */
    async writes(): Promise<Record<string, unknown>[]> {
      const state = await control<{ installations: { account: { login: string }; writes?: Record<string, unknown>[] }[] }>('state')
      return state.installations.find((item) => item.account.login === login)?.writes ?? []
    },
    /** The imported copy: "state|checks_state". */
    row: (number: number) => sql(`select state, checks_state from public.merge_requests where id = '${request(number).id}';`),
  }
}

export const test = base.extend<{ github: Github; admin: Page }>({
  admin: async ({ team }, use) => { await use(await team.as('admin')) },
  github: async ({ team, admin }, use) => { await use(await connectGithub(team as StackTeam, admin)) },
})

/** Opens a pull request page and waits for the live status to arrive. */
export async function openPull(page: Page, path: string) {
  await page.goto(path)
  await expect(page.getByRole('region', { name: 'Merge status' })).toBeVisible()
}

/** "Authorize GitHub", approved on the fake GitHub's own page. */
export async function authorizeGithub(page: Page) {
  await page.getByRole('button', { name: 'Authorize GitHub' }).click()
  await page.getByRole('button', { name: 'Authorize Policy Desk' }).click()
  await expect(page.getByText(`@${githubLogin}`).first()).toBeVisible()
}

export const action = (page: Page, name: 'Merge…' | 'Close pull request' | 'Reopen pull request') => page.getByRole('button', { name, exact: true })
export const checkRow = (page: Page, name: string) => page.getByRole('region', { name: /^(Pipeline|Checks)$/ }).getByRole('listitem').filter({ hasText: name })
