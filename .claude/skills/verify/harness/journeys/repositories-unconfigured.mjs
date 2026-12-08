// A server with no GitHub App: the Repositories page says so up front instead of failing on click.
// Needs `VERIFY_GITHUB=off .claude/skills/verify/scripts/up.sh`.
import { assert, createWorkspace, runJourney, signUp, uniqueUser } from '../lib.mjs'

await runJourney('repositories-unconfigured', async ({ page, shot, env }) => {
  assert(env.VERIFY_GITHUB === 'off', 'start the stack with VERIFY_GITHUB=off')
  const user = uniqueUser('repo-off')
  await signUp(page, user)
  const workspaceId = await createWorkspace(page, `Unconfigured ${user.name}`)
  await page.goto(`/${workspaceId}/repositories`)
  await page.getByText('GitHub isn’t set up on this server yet.').waitFor()
  assert(await page.getByRole('button', { name: 'Connect GitHub' }).count() === 0, 'no Connect button without a GitHub App')
  await shot('not-configured')
})
