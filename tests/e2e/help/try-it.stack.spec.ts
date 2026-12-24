import { expect, test, type StackTeam } from '../support/fixtures'
import { api } from '../support/stack'
import { openTryIt, reply, send, sendButton } from '../support/try-it'

test.describe('Try it: a real server', () => {
  test.skip(({ mode }) => mode !== 'stack', 'Needs the real API.')

  // The web app and the API are on different origins here, so this also proves CORS shows the ETag.
  test('a scanner key gets 200, then 304 with the ETag @smoke', async ({ page, team }) => {
    const { workspaceId, people } = team as StackTeam
    const created = await api('POST', `/api-keys?workspace_id=${workspaceId}`, people.admin.token, { name: 'Try it', scopes: ['scanner:policies:read'] })
    expect(created.status).toBe(201)

    await openTryIt(page)
    await send(page, created.body.key)
    await expect(reply(page)).toContainText('The call worked, and there are no policies')

    await page.getByRole('switch', { name: /Only if changed/ }).click()
    await sendButton(page).click()
    await expect(reply(page)).toContainText('Nothing changed since your last call')
  })

  // The page tells answers apart by the server’s own words, so they are checked against the real ones.
  test('the real refusals are explained, and a regular key reads a page', async ({ page, team }) => {
    const { workspaceId, people } = team as StackTeam
    const create = async (name: string, scope: string) => {
      const created = await api('POST', `/api-keys?workspace_id=${workspaceId}`, people.admin.token, { name, scopes: [scope] })
      expect(created.status).toBe(201)
      return created.body.key as string
    }
    const [scanner, regular] = await Promise.all([create('Scanner', 'scanner:policies:read'), create('Regular', 'policies:read')])

    await openTryIt(page)
    await send(page, regular)
    await expect(reply(page).getByRole('alert')).toContainText('“All policies” needs a scanner key.')
    await send(page, 'pdk_live_not0a0key0of0this0server')
    await expect(reply(page).getByRole('alert')).toContainText('The server did not accept this key.')

    await page.getByRole('button', { name: 'A page at a time', exact: true }).click()
    await page.getByLabel('Workspace ID').fill(workspaceId)
    await send(page, scanner)
    await expect(reply(page).getByRole('alert')).toContainText('“A page at a time” needs a regular key.')
    await send(page, regular)
    await expect(reply(page)).toContainText('This workspace has no active policies for these filters.')

    await page.getByLabel('Workspace ID').fill('00000000-0000-4000-8000-000000000009')
    await sendButton(page).click()
    await expect(reply(page).getByRole('alert')).toContainText('This key belongs to another workspace.')
  })
})
