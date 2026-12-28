import { openPolicies, openPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import { seedMockVersions, setMockPolicy } from '../support/policy-detail'

const NOTIFICATIONS_KEY = 'policy-desk.mock-notifications.v1'
const READ_CONFIRMATIONS_KEY = 'policy-desk.policy-read-confirmations.v1'

async function seedMockReadConfirmation(
  page: Parameters<typeof openPolicy>[0],
  {
    workspaceId,
    policyId,
    policyVersion,
    confirmedAt,
  }: { workspaceId: string; policyId: string; policyVersion: number; confirmedAt: string },
) {
  await page.evaluate(
    ([authKey, key, entry]) => {
      const user = JSON.parse(localStorage.getItem(authKey as string) ?? '{}') as { id?: string }
      if (!user.id) throw new Error('No signed-in mock user found')
      const rows = JSON.parse(localStorage.getItem(key as string) ?? '[]') as unknown[]
      rows.push({ ...(entry as object), userId: user.id })
      localStorage.setItem(key as string, JSON.stringify(rows))
    },
    [mockKeys.auth, READ_CONFIRMATIONS_KEY, { workspaceId, policyId, policyVersion, confirmedAt }] as const,
  )
}

test.describe('policy read confirmation for the reader', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage and request hooks')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('asks, waits for the server before showing success, and saves confirmation @smoke @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Using AI tools at work', 'publish')
    const page = await team.as('reviewer')
    await setMockPolicy(page, id, {
      description: 'Only use approved AI tools at work. Never paste customer data.',
      version: 2,
      readConfirmationRequired: true,
      readConfirmationVersion: 2,
    })

    await page.evaluate(() => sessionStorage.setItem('mock-delay:policy-read-confirm', '2000'))
    await openPolicy(page, team, id)

    await expect(page.locator('.policy-byline-facts').getByText('Your turn: read and confirm')).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Have you read this policy?' })).toBeVisible()
    await expect(
      page.getByText('Choose the button when you have read version 2. Your name and the date are saved. The owner and security admins can see them.'),
    ).toBeVisible()

    const confirmButton = page.getByRole('button', { name: 'I have read this' })
    await confirmButton.click()

    // While saving, button is disabled and says "Saving…"; success must NOT show yet.
    const savingButton = page.getByRole('button', { name: 'Saving…' })
    await expect(savingButton).toBeDisabled()
    expect(await page.locator('.rd-done').count()).toBe(0)

    await expect(page.getByText('Saved. You read version 2.')).toBeVisible()
    await expect(page.getByText(/You read version 2 on \d{1,2} [A-Z][a-z]{2} \d{4}\./)).toBeVisible()
    await expect(page.locator('.policy-byline-facts').getByText('Your turn: read and confirm')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'I have read this' })).toHaveCount(0)

    // Persists after reload.
    await page.reload()
    await expect(page.getByText(/You read version 2 on \d{1,2} [A-Z][a-z]{2} \d{4}\./)).toBeVisible()
  })

  test('asks again after a new version and opens Compare versions @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Using AI tools at work', 'publish')
    const page = await team.as('reviewer')
    await setMockPolicy(page, id, {
      description: 'Version 2 updated rule text.',
      version: 2,
      readConfirmationRequired: true,
      readConfirmationVersion: 2,
    })
    await seedMockVersions(page, id, [
      { version: 1, description: 'Version 1 rule text.', status: 'active' },
      { version: 2, description: 'Version 2 updated rule text.', status: 'active' },
    ])
    await seedMockReadConfirmation(page, {
      workspaceId: team.workspaceId,
      policyId: id,
      policyVersion: 1,
      confirmedAt: '2026-06-03T12:00:00Z',
    })

    await openPolicy(page, team, id)

    await expect(page.getByRole('heading', { level: 2, name: 'The text changed since you read it' })).toBeVisible()
    await expect(
      page.getByText('You read version 1 on 3 Jun 2026. Version 2 is the one that applies now.'),
    ).toBeVisible()
    await page.getByRole('button', { name: 'See what changed' }).click()
    await expect(page.getByRole('dialog', { name: 'Compare versions' })).toBeVisible()
    await page.getByRole('dialog', { name: 'Compare versions' }).getByRole('button', { name: 'Close' }).first().click()

    await page.getByRole('button', { name: 'I have read version 2' }).click()
    await expect(page.getByText('Saved. You read version 2.')).toBeVisible()
    await expect(page.getByText(/You read version 2 on \d{1,2} [A-Z][a-z]{2} \d{4}\./)).toBeVisible()
  })

  test('new version published while reading shows the new version and never confirms it automatically @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Keep secrets out of code', 'publish')
    const page = await team.as('reviewer')
    await setMockPolicy(page, id, {
      description: 'Version 2 text while reading.',
      version: 2,
      readConfirmationRequired: true,
      readConfirmationVersion: 2,
    })

    await openPolicy(page, team, id)
    await expect(page.getByText('Version 2 text while reading.')).toBeVisible()

    // Someone publishes version 3 before the reader clicks confirm.
    await setMockPolicy(page, id, {
      description: 'Version 3 brand new rule text.',
      version: 3,
      readConfirmationVersion: 3,
    })

    await page.getByRole('button', { name: 'I have read this' }).click()

    await expect(page.getByText('Version 3 brand new rule text.')).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'The text changed while you were reading' })).toBeVisible()
    await expect(page.getByText('The newest version is shown above. Read it, then confirm.')).toBeVisible()
    await expect(page.getByText(/You read version 3 on/)).toHaveCount(0)
    await expect(page.getByText(/Saved\./)).toHaveCount(0)

    await page.getByRole('button', { name: 'I have read version 3' }).click()
    await expect(page.getByText('Saved. You read version 3.')).toBeVisible()
    await expect(page.getByText(/You read version 3 on \d{1,2} [A-Z][a-z]{2} \d{4}\./)).toBeVisible()
  })

  test('policy turned off while reading shows the off message and does not confirm @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Paused rule', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, id, {
      version: 1,
      status: 'active',
      readConfirmationRequired: true,
      readConfirmationVersion: 1,
    })

    await openPolicy(page, team, id)
    await expect(page.getByRole('button', { name: 'I have read this' })).toBeVisible()

    await setMockPolicy(page, id, { status: 'inactive' })
    await page.getByRole('button', { name: 'I have read this' }).click()

    await expect(page.getByText('This policy is off. You don’t need to confirm.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'I have read this' })).toHaveCount(0)
    await expect(page.getByText(/Saved\./)).toHaveCount(0)

    // Turning the policy back on in the same page clears the conflict and asks again.
    await page.getByRole('switch', { name: 'Applies to AI checks' }).click()
    await expect(page.getByRole('button', { name: 'I have read this' })).toBeVisible()
    await expect(page.getByText('This policy is off. You don’t need to confirm.')).toHaveCount(0)
  })

  test('See what changed compares the version read with a newer version that arrives while open @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Using AI tools at work', 'publish')
    const page = await team.as('reviewer')
    await setMockPolicy(page, id, {
      description: 'Version 2 rule text.',
      version: 2,
      readConfirmationRequired: true,
      readConfirmationVersion: 2,
    })
    await seedMockVersions(page, id, [
      { version: 1, description: 'Version 1 original text.', status: 'active' },
      { version: 2, description: 'Version 2 rule text.', status: 'active' },
      { version: 3, description: 'Version 3 latest text.', status: 'active' },
    ])
    await seedMockReadConfirmation(page, {
      workspaceId: team.workspaceId,
      policyId: id,
      policyVersion: 1,
      confirmedAt: '2026-06-03T12:00:00Z',
    })

    await openPolicy(page, team, id)
    await expect(page.getByText('You read version 1 on 3 Jun 2026. Version 2 is the one that applies now.')).toBeVisible()

    // Version 3 arrives before the reader confirms version 2.
    await setMockPolicy(page, id, {
      description: 'Version 3 latest text.',
      version: 3,
      readConfirmationVersion: 3,
    })
    await page.getByRole('button', { name: 'I have read version 2' }).click()
    await expect(page.getByRole('heading', { level: 2, name: 'The text changed while you were reading' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'I have read version 3' })).toBeVisible()

    await page.getByRole('button', { name: 'See what changed' }).click()
    const dialog = page.getByRole('dialog', { name: 'Compare versions' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('From v1 to v3:')
    await expect(dialog).toContainText('1 original')
    await expect(dialog).toContainText('3 latest')
  })

  test('Your turn is one flat list with right count when more than 30 rows need action @regression', async ({ team }) => {
    await team.setReview(true)
    const page = await team.as('admin')
    await page.evaluate(([key, wsId]) => {
      const base = Date.now()
      const approveItems = Array.from({ length: 35 }, (_, i) => ({
        id: `approve-${i}`,
        workspaceId: wsId,
        name: `Approve policy ${String(i + 1).padStart(2, '0')}`,
        description: 'Needs approval.',
        labels: [],
        status: 'pending',
        effectiveFrom: null,
        effectiveUntil: null,
        ownerId: 'u-other',
        createdBy: 'Other Member',
        createdAt: new Date(base - i * 1000).toISOString(),
        updatedAt: new Date(base - i * 1000).toISOString(),
        version: 1,
        submittedBy: 'u-other',
        submittedAt: new Date(base - i * 1000).toISOString(),
        readConfirmationRequired: false,
        readConfirmationVersion: 1,
      }))
      const readItems = Array.from({ length: 5 }, (_, i) => ({
        id: `read-${i}`,
        workspaceId: wsId,
        name: `Read policy ${String(i + 1).padStart(2, '0')}`,
        description: 'Needs read confirmation.',
        labels: [],
        status: 'active',
        effectiveFrom: null,
        effectiveUntil: null,
        ownerId: 'u-other',
        createdBy: 'Other Member',
        createdAt: new Date(base - (100 + i) * 1000).toISOString(),
        updatedAt: new Date(base - (100 + i) * 1000).toISOString(),
        version: 1,
        submittedBy: null,
        submittedAt: null,
        readConfirmationRequired: true,
        readConfirmationVersion: 1,
      }))
      localStorage.setItem(key as string, JSON.stringify([...approveItems, ...readItems]))
    }, [mockKeys.policies, team.workspaceId] as const)

    await page.goto(`/${team.workspaceId}/policies?tab=turn`)
    await expect(page.getByRole('button', { name: /Your turn/ })).toContainText('40')
    await expect(page.getByRole('heading', { level: 2, name: /To approve/ })).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 2, name: /To read/ })).toHaveCount(0)
    await expect(page.locator('.policy-entry')).toHaveCount(30)

    // Reaching the end of the feed auto-loads the next batch through the sentinel observer,
    // which replaces the Show more button, so scroll to it instead of racing a click.
    await page.locator('.policy-feed-more').scrollIntoViewIfNeeded()
    await expect(page.locator('.policy-entry')).toHaveCount(40)
    await expect(page.getByRole('link', { name: 'Approve policy 01' })).toContainText('Your turn: approve v1')
    await expect(page.getByRole('link', { name: 'Read policy 01' })).toContainText('Your turn: read and confirm')
  })

  test('not approved yet shows waiting message without a confirm button @regression', async ({ team }) => {
    await team.setReview(true)
    const id = await team.createPolicy('admin', 'Draft rule to read later', 'draft')
    const page = await team.as('reviewer')
    await setMockPolicy(page, id, {
      readConfirmationRequired: true,
      readConfirmationVersion: 1,
    })

    await openPolicy(page, team, id)
    await expect(page.getByText('People are asked when the policy is on.')).toBeVisible()
    await expect(page.getByRole('button', { name: /I have read/ })).toHaveCount(0)
  })

  test('no connection shows error alert and Try again without showing success @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Offline test policy', 'publish')
    const page = await team.as('reviewer')
    await setMockPolicy(page, id, {
      version: 2,
      readConfirmationRequired: true,
      readConfirmationVersion: 2,
    })
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-read-confirm', 'offline'))

    await openPolicy(page, team, id)
    await page.getByRole('button', { name: 'I have read this' }).click()

    await expect(page.getByRole('alert')).toContainText('Couldn’t save this. Check your connection, then try again.')
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
    await expect(page.getByText(/You read version 2 on/)).toHaveCount(0)

    await page.evaluate(() => sessionStorage.removeItem('mock-fail:policy-read-confirm'))
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByText('Saved. You read version 2.')).toBeVisible()
  })

  test('Your turn shows policies to read for reviewers and keeps approvals separate for admins @regression', async ({ team }) => {
    await team.setReview(true)
    const approveId = await team.createPolicy('security_admin', 'Waiting approval policy', 'publish')
    const readId = await team.createPolicy('admin', 'Read me policy', 'draft')
    const page = await team.as('admin')
    await setMockPolicy(page, readId, {
      status: 'active',
      version: 2,
      readConfirmationRequired: true,
      readConfirmationVersion: 2,
    })
    await setMockPolicy(page, approveId, {
      status: 'pending',
    })

    await openPolicies(page, team)
    const turnTab = page.getByRole('button', { name: /Your turn/ })
    await expect(turnTab).toContainText('2')
    await turnTab.click()

    await expect(page.getByRole('heading', { level: 2, name: /To approve/ })).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 2, name: /To read/ })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Waiting approval policy' })).toContainText('Your turn: approve v1')
    await expect(page.getByRole('link', { name: 'Read me policy' })).toContainText('Your turn: read and confirm')

    // Now as a reviewer: sees only policies to read under Your turn.
    const reviewerPage = await team.as('reviewer')
    await openPolicies(reviewerPage, team)
    const reviewerTurn = reviewerPage.getByRole('button', { name: /Your turn/ })
    await expect(reviewerTurn).toContainText('1')
    await reviewerTurn.click()
    await expect(reviewerPage.getByRole('link', { name: 'Read me policy' })).toBeVisible()
    await expect(reviewerPage.getByRole('link', { name: 'Waiting approval policy' })).toHaveCount(0)

    // Confirm it, return to Your turn, see caught-up empty state.
    await reviewerPage.getByRole('link', { name: 'Read me policy' }).click()
    await reviewerPage.getByRole('button', { name: 'I have read this' }).click()
    await expect(reviewerPage.getByText('Saved. You read version 2.')).toBeVisible()

    await reviewerPage.goto(`/${team.workspaceId}/policies?tab=turn`)
    await expect(reviewerPage.getByRole('heading', { name: 'You’re all caught up' })).toBeVisible()
    await expect(reviewerPage.getByText('There is nothing you need to read.')).toBeVisible()
    await expect(reviewerPage.getByRole('button', { name: 'See all policies' })).toBeVisible()

    // Admin checks that an active policy ending soon AND needing read confirmation counts once.
    const bothPage = await team.as('admin')
    await bothPage.evaluate(([key, id]) => {
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
      const list = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string }[]
      localStorage.setItem(key as string, JSON.stringify(list.map((p) => p.id === id ? { ...p, effectiveUntil: tomorrow } : p)))
    }, [mockKeys.policies, readId] as const)
    await openPolicies(bothPage, team)
    await expect(bothPage.getByRole('button', { name: /Your turn/ })).toContainText('2')
    await bothPage.getByRole('button', { name: /Your turn/ }).click()
    const readEntry = bothPage.getByRole('link', { name: 'Read me policy' })
    await expect(readEntry).toContainText('Your turn: read and confirm')
    await expect(readEntry).toContainText('Your turn: ends')

    // In Select mode, "Your turn: read and confirm" stays out of the way.
    await bothPage.getByRole('button', { name: 'Select' }).click()
    const selectCheckbox = bothPage.getByRole('checkbox', { name: 'Read me policy' })
    await expect(selectCheckbox).toBeVisible()
    await expect(selectCheckbox).not.toContainText('Your turn: read and confirm')
    await selectCheckbox.click()
    await expect(selectCheckbox).toHaveAttribute('aria-checked', 'true')
    await bothPage.getByRole('button', { name: 'Cancel' }).click()
  })

  test('request and reminder notifications show approved copy and open the policy @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Using AI tools at work', 'publish')
    const page = await team.as('reviewer')
    await setMockPolicy(page, id, {
      version: 2,
      readConfirmationRequired: true,
      readConfirmationVersion: 2,
    })

    const now = new Date().toISOString()
    await page.evaluate(
      ([key, wsId, policyId, createdAt]) => {
        localStorage.setItem(
          key as string,
          JSON.stringify([
            {
              id: 'ntf-req-1',
              category: 'workspace',
              type: 'workspace.policy_read_required',
              title: 'Please read “Using AI tools at work” and confirm',
              body: 'Open the policy, read it, then choose “I have read this”.',
              link: `/${wsId}/policies/${policyId}`,
              workspace: { id: wsId, name: 'Test Workspace' },
              createdAt,
              readAt: null,
            },
            {
              id: 'ntf-rem-1',
              category: 'workspace',
              type: 'workspace.policy_read_required',
              title: 'Reminder: please read “Using AI tools at work”',
              body: 'Open the policy, read it, then choose “I have read this”.',
              link: `/${wsId}/policies/${policyId}`,
              workspace: { id: wsId, name: 'Test Workspace' },
              createdAt,
              readAt: null,
            },
          ]),
        )
      },
      [NOTIFICATIONS_KEY, team.workspaceId, id, now] as const,
    )

    await page.goto(`/${team.workspaceId}/notifications`)
    await expect(page.getByText('Please read “Using AI tools at work” and confirm')).toBeVisible()
    await expect(page.getByText('Open the policy, read it, then choose “I have read this”.').first()).toBeVisible()
    await expect(page.getByText('Reminder: please read “Using AI tools at work”')).toBeVisible()

    // Pressing request notification opens the policy.
    await page.getByRole('link', { name: /Please read “Using AI tools at work” and confirm/ }).click()
    await expect(page).toHaveURL(new RegExp(`/policies/${id}$`))
    await expect(page.getByRole('heading', { level: 1, name: 'Using AI tools at work' })).toBeVisible()

    // Pressing reminder notification opens the policy.
    await page.goto(`/${team.workspaceId}/notifications`)
    await page.getByRole('link', { name: /Reminder: please read “Using AI tools at work”/ }).click()
    await expect(page).toHaveURL(new RegExp(`/policies/${id}$`))
  })
})
