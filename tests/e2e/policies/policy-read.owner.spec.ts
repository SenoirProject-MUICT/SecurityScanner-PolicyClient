import { openPolicies, openPolicy, policyCard } from '../support/app'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import { setMockPolicy } from '../support/policy-detail'

const READ_CONFIRMATIONS_KEY = 'policy-desk.policy-read-confirmations.v1'

async function seedMockReadConfirmation(
  page: Parameters<typeof openPolicy>[0],
  {
    workspaceId,
    policyId,
    userId,
    policyVersion,
    confirmedAt,
  }: { workspaceId: string; policyId: string; userId: string; policyVersion: number; confirmedAt: string },
) {
  await page.evaluate(
    ([key, entry]) => {
      const rows = JSON.parse(localStorage.getItem(key as string) ?? '[]') as unknown[]
      rows.push(entry)
      localStorage.setItem(key as string, JSON.stringify(rows))
    },
    [READ_CONFIRMATIONS_KEY, { workspaceId, policyId, userId, policyVersion, confirmedAt }] as const,
  )
}

async function getMockMemberIds(page: Parameters<typeof openPolicy>[0], workspaceId: string) {
  return page.evaluate(
    ([key, wsId]) => {
      const data = JSON.parse(localStorage.getItem(key as string) ?? '{}') as {
        members?: Array<{ workspaceId: string; userId: string; role: string; status: string; name: string }>
      }
      return (data.members ?? [])
        .filter((m) => m.workspaceId === wsId && m.status === 'active')
        .map((m) => ({ userId: m.userId, role: m.role, name: m.name }))
    },
    [mockKeys.workspaces, workspaceId] as const,
  )
}

test.describe('policy read confirmation for the Owner', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage and request hooks')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('reviewer sees nothing of the switch, counts, or readers sheet @smoke @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Access reviews every quarter', 'publish')
    const page = await team.as('reviewer')
    await setMockPolicy(page, id, {
      description: 'Check access every quarter.',
      version: 3,
      readConfirmationRequired: true,
      readConfirmationVersion: 3,
    })

    await openPolicy(page, team, id)
    await expect(page.getByRole('heading', { level: 1, name: 'Access reviews every quarter' })).toBeVisible()
    await expect(page.getByText('Ask everyone to read this')).toHaveCount(0)
    await expect(page.getByRole('switch', { name: 'Ask everyone to read this' })).toHaveCount(0)
    await expect(page.getByText('Read by')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'See who has not' })).toHaveCount(0)
  })

  test('Owner turns asking on and off with confirmation, and switch never flips before server answers @smoke @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Access reviews every quarter', 'publish')
    const page = await team.as('owner')
    await setMockPolicy(page, id, {
      description: 'Check access every quarter.',
      version: 3,
      readConfirmationRequired: false,
      readConfirmationVersion: 3,
    })

    await openPolicy(page, team, id)

    const askSwitch = page.getByRole('switch', { name: 'Ask everyone to read this' })
    await expect(askSwitch).toBeVisible()
    await expect(askSwitch).not.toBeChecked()

    // Open confirm dialog before turning on.
    await askSwitch.click()
    const askDialog = page.getByRole('alertdialog')
    await expect(askDialog.getByRole('heading', { name: 'Ask everyone to read this policy?' })).toBeVisible()
    await expect(askDialog.getByText('3 people have not read version 3 yet. They are asked in Zentra. New members are asked when they join.')).toBeVisible()
    await expect(askDialog.getByText('If the text changes, everyone is asked again.')).toBeVisible()

    // Delay the server call so we can verify the switch does NOT flip optimistically.
    await page.evaluate(() => sessionStorage.setItem('mock-delay:policy-read-setting', '1200'))
    await askDialog.getByRole('button', { name: 'Ask 3 people' }).click()
    await expect(askSwitch).not.toBeChecked()
    await expect(page.getByText('Saving…')).toBeVisible()

    // Once server succeeds, switch turns On and Read by appears.
    await expect(askSwitch).toBeChecked()
    await expect(page.getByText('Read by')).toBeVisible()
    await expect(page.getByText('0 of 3 people')).toBeVisible()

    // Failed change keeps the switch at its server state and says so.
    await page.evaluate(() => {
      sessionStorage.removeItem('mock-delay:policy-read-setting')
      sessionStorage.setItem('mock-fail:policy-read-setting', 'offline')
    })
    await askSwitch.click()
    const stopDialog = page.getByRole('alertdialog')
    await expect(stopDialog.getByText('Stop asking people to read this?')).toBeVisible()
    await expect(stopDialog.getByText('Their answers are kept.')).toBeVisible()
    await stopDialog.getByRole('button', { name: 'Stop asking' }).click()

    await expect(page.getByText('Couldn’t save this. Check your connection, then try again.')).toBeVisible()
    await expect(askSwitch).toBeChecked()

    // Succeeding turn-off actually switches off.
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:policy-read-setting'))
    await askSwitch.click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Stop asking' }).click()
    await expect(askSwitch).not.toBeChecked()
    await expect(page.getByText('Read by')).toHaveCount(0)
  })

  test('shows counts, who has not, sends one reminder on double click, and shows cooldown @smoke @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Access reviews every quarter', 'publish')
    const page = await team.as('owner')
    await setMockPolicy(page, id, {
      description: 'Check access every quarter.',
      version: 3,
      readConfirmationRequired: true,
      readConfirmationVersion: 3,
    })

    const members = await getMockMemberIds(page, team.workspaceId)
    const owner = members.find((m) => m.role === 'owner')!
    await seedMockReadConfirmation(page, {
      workspaceId: team.workspaceId,
      policyId: id,
      userId: owner.userId,
      policyVersion: 3,
      confirmedAt: new Date().toISOString(),
    })

    await openPolicy(page, team, id)
    await expect(page.getByText('1 of 3 people')).toBeVisible()

    await page.getByRole('button', { name: 'See who has not' }).click()
    const sheet = page.getByRole('dialog', { name: 'Who has read this' })
    await expect(sheet).toBeVisible()
    await expect(sheet.getByText('Access reviews every quarter, version 3')).toBeVisible()
    await expect(sheet.getByRole('heading', { name: /Not yet\s+2/ })).toBeVisible()
    await expect(sheet.getByRole('heading', { name: /Read\s+1/ })).toBeVisible()
    await expect(sheet.getByText('They get a notification in Zentra.')).toBeVisible()

    // Synchronous double click Remind — must only send once and disable while sending.
    await page.evaluate(() => sessionStorage.setItem('mock-delay:policy-read-remind', '600'))
    const remindButton = sheet.getByRole('button', { name: 'Remind 2 people' })
    await remindButton.evaluate((el) => {
      ;(el as HTMLButtonElement).click()
      ;(el as HTMLButtonElement).click()
    })
    await expect(sheet.getByRole('button', { name: 'Sending…' })).toBeDisabled()

    await expect(page.getByText('Reminder sent to 2 people')).toBeVisible()
    await expect(sheet.getByText('Reminded today. You can remind them again tomorrow.')).toBeVisible()
    await expect(sheet.getByRole('button', { name: /Remind/ })).toHaveCount(0)

    const remindCalls = await page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policy-read-remind') || '0'))
    expect(remindCalls).toBe(1)
  })

  test('shows reminder error, nobody yet, everyone, loading skeleton, and load error states @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Access reviews every quarter', 'publish')
    const page = await team.as('owner')
    await setMockPolicy(page, id, {
      description: 'Check access every quarter.',
      version: 3,
      readConfirmationRequired: true,
      readConfirmationVersion: 3,
    })

    // 1. Load error state + retry.
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-read-list', '1'))
    await openPolicy(page, team, id)
    await page.getByRole('button', { name: 'See who has not' }).click()
    const sheet = page.getByRole('dialog', { name: 'Who has read this' })
    await expect(sheet.getByText('We couldn’t load this list')).toBeVisible()
    await expect(sheet.getByText('Check your connection, then try again.')).toBeVisible()

    // 2. Loading skeleton then nobody yet (0 of 3).
    await page.evaluate(() => {
      sessionStorage.removeItem('mock-fail:policy-read-list')
      sessionStorage.setItem('mock-delay:policy-read-list', '700')
    })
    await sheet.getByRole('button', { name: 'Try again' }).click()
    await expect(sheet.getByRole('status').filter({ hasText: 'Loading who has read this' })).toBeVisible()
    await expect(sheet.getByRole('heading', { name: /Not yet\s+3/ })).toBeVisible()
    await expect(sheet.getByRole('heading', { name: /Read\s+0/ })).toBeVisible()

    // 3. Reminder failure toast.
    await page.evaluate(() => {
      sessionStorage.removeItem('mock-delay:policy-read-list')
      sessionStorage.setItem('mock-fail:policy-read-remind', 'offline')
    })
    await sheet.getByRole('button', { name: 'Remind 3 people' }).click()
    await expect(page.getByText('Couldn’t send the reminder. Try again.')).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Remind 3 people' })).toBeVisible()

    // 4. Everyone has read.
    const members = await getMockMemberIds(page, team.workspaceId)
    for (const member of members) {
      await seedMockReadConfirmation(page, {
        workspaceId: team.workspaceId,
        policyId: id,
        userId: member.userId,
        policyVersion: 3,
        confirmedAt: new Date().toISOString(),
      })
    }
    await page.reload()
    await expect(page.getByText('3 of 3 people')).toBeVisible()
    await page.getByRole('button', { name: 'See who has not' }).click()
    const allSheet = page.getByRole('dialog', { name: 'Who has read this' })
    await expect(allSheet.getByText('Everyone has read version 3')).toBeVisible()
    await expect(allSheet.getByText(/All 3 people confirmed\. The last one was /)).toBeVisible()
    await expect(allSheet.getByRole('button', { name: /Remind/ })).toHaveCount(0)
  })

  test('non-active policy shows "People are asked when the policy is on." @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Draft policy text', 'draft')
    const page = await team.as('owner')
    await setMockPolicy(page, id, {
      description: 'Draft body.',
      version: 1,
      status: 'draft',
      readConfirmationRequired: true,
      readConfirmationVersion: 1,
    })

    await openPolicy(page, team, id)
    await expect(page.getByLabel('Lifecycle', { exact: true }).getByText('People are asked when the policy is on.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'See who has not' })).toHaveCount(0)
  })

  test('counts reset after a new version changes the policy text @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Access reviews every quarter', 'publish')
    const page = await team.as('owner')
    await setMockPolicy(page, id, {
      description: 'Old policy text.',
      version: 1,
      readConfirmationRequired: true,
      readConfirmationVersion: 1,
    })

    const members = await getMockMemberIds(page, team.workspaceId)
    for (const member of members) {
      await seedMockReadConfirmation(page, {
        workspaceId: team.workspaceId,
        policyId: id,
        userId: member.userId,
        policyVersion: 1,
        confirmedAt: '2026-12-20T10:00:00Z',
      })
    }

    await openPolicy(page, team, id)
    await expect(page.getByText('3 of 3 people')).toBeVisible()

    // Edit description to publish version 2.
    await page.getByRole('button', { name: 'Edit' }).click()
    await page.getByRole('textbox', { name: /Summary/i }).fill('New updated policy text for version 2.')
    await page.getByRole('button', { name: /Save|Publish/i }).first().click()
    await expect(page.getByText('0 of 3 people')).toBeVisible()
  })

  test('on, off, on again counts only unconfirmed people and handles singular, nobody left, and report error @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Access reviews every quarter', 'publish')
    const page = await team.as('owner')
    await setMockPolicy(page, id, {
      description: 'Check access every quarter.',
      version: 3,
      readConfirmationRequired: true,
      readConfirmationVersion: 3,
    })

    const members = await getMockMemberIds(page, team.workspaceId)
    await seedMockReadConfirmation(page, {
      workspaceId: team.workspaceId,
      policyId: id,
      userId: members[0]!.userId,
      policyVersion: 3,
      confirmedAt: new Date().toISOString(),
    })

    // On -> Off -> On with 1 already read (2 left).
    await openPolicy(page, team, id)
    await expect(page.getByText('1 of 3 people')).toBeVisible()
    const askSwitch = page.getByRole('switch', { name: 'Ask everyone to read this' })
    await askSwitch.click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Stop asking' }).click()
    await expect(askSwitch).not.toBeChecked()

    await askSwitch.click()
    let dialog = page.getByRole('alertdialog')
    await expect(dialog.getByText('2 people have not read version 3 yet. They are asked in Zentra. New members are asked when they join.')).toBeVisible()
    await expect(dialog.getByText('If the text changes, everyone is asked again.')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Ask 2 people' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel' }).click()

    // Singular (1 person left).
    await seedMockReadConfirmation(page, {
      workspaceId: team.workspaceId,
      policyId: id,
      userId: members[1]!.userId,
      policyVersion: 3,
      confirmedAt: new Date().toISOString(),
    })
    await page.reload()
    await expect(askSwitch).not.toBeChecked()
    await askSwitch.click()
    dialog = page.getByRole('alertdialog')
    await expect(dialog.getByText('1 person has not read version 3 yet. They are asked in Zentra. New members are asked when they join.')).toBeVisible()
    await expect(dialog.getByText('If the text changes, everyone is asked again.')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Ask 1 person' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel' }).click()

    // Nobody left (all 3 read version 3).
    await seedMockReadConfirmation(page, {
      workspaceId: team.workspaceId,
      policyId: id,
      userId: members[2]!.userId,
      policyVersion: 3,
      confirmedAt: new Date().toISOString(),
    })
    await page.reload()
    await expect(askSwitch).not.toBeChecked()
    await askSwitch.click()
    dialog = page.getByRole('alertdialog')
    await expect(dialog.getByText('Everyone has read version 3. New members are asked when they join.')).toBeVisible()
    await expect(dialog.getByText('If the text changes, everyone is asked again.')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Turn on' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Turn on' }).click()
    await expect(askSwitch).toBeChecked()
    await expect(page.getByText('3 of 3 people')).toBeVisible()

    // Report failed while switch is off: no number, button says "Ask people".
    await askSwitch.click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Stop asking' }).click()
    await expect(askSwitch).not.toBeChecked()
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-read-list', '1'))
    await page.reload()
    await expect(askSwitch).not.toBeChecked()
    await askSwitch.click()
    dialog = page.getByRole('alertdialog')
    await expect(dialog.getByRole('button', { name: 'Ask people' })).toBeVisible()
    await expect(dialog.getByText(/\d+ people/)).toHaveCount(0)
    await expect(dialog.getByText('If the text changes, everyone is asked again.')).toBeVisible()
  })

  test('enabling while the initial report is still loading cancels the stale read and shows the Remind footer @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Access reviews every quarter', 'publish')
    const page = await team.as('owner')
    await setMockPolicy(page, id, {
      description: 'Check access every quarter.',
      version: 3,
      readConfirmationRequired: false,
      readConfirmationVersion: 3,
    })

    // Hold the initial report GET (captured with required=false) open while we turn the switch on.
    await page.evaluate(() => {
      sessionStorage.setItem('mock-calls:policy-read-list', '0')
      sessionStorage.setItem('mock-delay:policy-read-list', '4000')
    })
    await openPolicy(page, team, id)
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policy-read-list') || '0'))).toBe(1)

    const askSwitch = page.getByRole('switch', { name: 'Ask everyone to read this' })
    await expect(askSwitch).toBeVisible()
    await askSwitch.click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog.getByRole('button', { name: 'Ask people' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Ask people' }).click()

    await expect(askSwitch).toBeChecked()
    // Proves cancel-before-invalidate aborted the initial GET and sent a second report request.
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policy-read-list') || '0'))).toBeGreaterThanOrEqual(2)
    await expect(page.getByText('0 of 3 people')).toBeVisible()
    await page.getByRole('button', { name: 'See who has not' }).click()
    const sheet = page.getByRole('dialog', { name: 'Who has read this' })
    await expect(sheet.getByRole('button', { name: 'Remind 3 people' })).toBeVisible()
  })

  test('activating an inactive policy while the initial report is still loading cancels the stale read and shows the Remind footer @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Access reviews every quarter', 'publish')
    const page = await team.as('owner')
    await setMockPolicy(page, id, {
      description: 'Check access every quarter.',
      version: 3,
      status: 'inactive',
      readConfirmationRequired: true,
      readConfirmationVersion: 3,
    })

    // Hold the initial report GET (captured with status=inactive) open while we turn the policy on.
    await page.evaluate(() => {
      sessionStorage.setItem('mock-calls:policy-read-list', '0')
      sessionStorage.setItem('mock-delay:policy-read-list', '4000')
    })
    await openPolicy(page, team, id)
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policy-read-list') || '0'))).toBe(1)

    const statusSwitch = page.getByRole('switch', { name: 'Applies to AI checks' })
    await expect(statusSwitch).not.toBeChecked()
    await statusSwitch.click()
    await expect(statusSwitch).toBeChecked()

    // Proves cancel-before-invalidate aborted the initial GET and sent a second report request.
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policy-read-list') || '0'))).toBeGreaterThanOrEqual(2)
    await expect(page.getByText('0 of 3 people')).toBeVisible()
    await page.getByRole('button', { name: 'See who has not' }).click()
    const sheet = page.getByRole('dialog', { name: 'Who has read this' })
    await expect(sheet.getByRole('button', { name: 'Remind 3 people' })).toBeVisible()
  })

  test('confirming a read while the initial report is still loading cancels the stale read and updates the count @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Access reviews every quarter', 'publish')
    const page = await team.as('owner')
    await setMockPolicy(page, id, {
      description: 'Check access every quarter.',
      version: 3,
      readConfirmationRequired: true,
      readConfirmationVersion: 3,
    })

    await page.evaluate(() => {
      sessionStorage.setItem('mock-calls:policy-read-list', '0')
      sessionStorage.setItem('mock-delay:policy-read-list', '4000')
    })
    await openPolicy(page, team, id)
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policy-read-list') || '0'))).toBe(1)

    await page.getByRole('button', { name: 'I have read this' }).click()
    await expect(page.getByText('Saved. You read version 3.')).toBeVisible()

    // Proves cancel-before-invalidate aborted the initial GET and sent a second report request.
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policy-read-list') || '0'))).toBeGreaterThanOrEqual(2)
    await expect(page.getByText('1 of 3 people')).toBeVisible()
    await page.getByRole('button', { name: 'See who has not' }).click()
    const sheet = page.getByRole('dialog', { name: 'Who has read this' })
    await expect(sheet.getByRole('heading', { name: /Read\s+1/ })).toBeVisible()
    await expect(sheet.getByRole('heading', { name: /Not yet\s+2/ })).toBeVisible()
  })

  test('conflict after another user publishes a new version never shows the old Read by count or Everyone sheet @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Access reviews every quarter', 'publish')
    const page = await team.as('owner')
    await setMockPolicy(page, id, {
      description: 'Version 3 text.',
      version: 3,
      readConfirmationRequired: true,
      readConfirmationVersion: 3,
    })
    const members = await getMockMemberIds(page, team.workspaceId)
    for (const member of members) {
      await seedMockReadConfirmation(page, {
        workspaceId: team.workspaceId,
        policyId: id,
        userId: member.userId,
        policyVersion: 3,
        confirmedAt: '2026-12-20T10:00:00Z',
      })
    }

    await openPolicy(page, team, id)
    await expect(page.getByText('3 of 3 people')).toBeVisible()

    // Simulate another user publishing version 4 while the owner edits version 3.
    await page.getByRole('button', { name: 'Edit' }).click()
    await setMockPolicy(page, id, {
      description: 'Version 4 published by another admin.',
      version: 4,
      readConfirmationVersion: 4,
    })
    await page.evaluate(() => sessionStorage.setItem('mock-delay:policy-read-list', '2000'))
    await page.getByRole('textbox', { name: /Summary/i }).fill('Owner stale edit on v3.')
    await page.getByRole('button', { name: /Save|Publish/i }).first().click()
    await expect(page.getByRole('button', { name: 'Load latest' })).toBeVisible()

    // Close the editor (discarding typed draft); conflict already refreshed policies to version 4.
    await page.getByRole('button', { name: 'Cancel' }).click()
    const discard = page.getByRole('button', { name: /Discard/i })
    if (await discard.isVisible().catch(() => false)) await discard.click()

    await expect(page.getByText('Version 4 published by another admin.')).toBeVisible()
    // Old v3 count must NEVER appear next to v4 text.
    await expect(page.getByText('3 of 3 people')).toHaveCount(0)

    // Once v4 report loads, spine and sheet show 0 of 3 and offer Remind 3 people.
    await expect(page.getByText('0 of 3 people')).toBeVisible()
    await page.getByRole('button', { name: 'See who has not' }).click()
    const sheet = page.getByRole('dialog', { name: 'Who has read this' })
    await expect(sheet.getByText('Everyone has read version 3')).toHaveCount(0)
    await expect(sheet.getByText('Access reviews every quarter, version 4')).toBeVisible()
    await expect(sheet.getByRole('heading', { name: /Not yet\s+3/ })).toBeVisible()
    await expect(sheet.getByRole('heading', { name: /Read\s+0/ })).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Remind 3 people' })).toBeVisible()
  })

  test('readers sheet never shows stale Everyone state while a newer version report loads after Load latest @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Access reviews every quarter', 'publish')
    const page = await team.as('owner')
    await setMockPolicy(page, id, {
      description: 'Version 3 text.',
      version: 3,
      readConfirmationRequired: true,
      readConfirmationVersion: 3,
    })
    const members = await getMockMemberIds(page, team.workspaceId)
    for (const member of members) {
      await seedMockReadConfirmation(page, {
        workspaceId: team.workspaceId,
        policyId: id,
        userId: member.userId,
        policyVersion: 3,
        confirmedAt: '2026-12-20T10:00:00Z',
      })
    }

    await openPolicy(page, team, id)
    await expect(page.getByText('3 of 3 people')).toBeVisible()
    await page.getByRole('button', { name: 'See who has not' }).click()
    const sheet = page.getByRole('dialog', { name: 'Who has read this' })
    await expect(sheet.getByText('Everyone has read version 3')).toBeVisible()
    await sheet.getByRole('button', { name: 'Close' }).click()

    // Another admin publishes version 4; owner hits conflict and clicks Load latest while v4 report is delayed.
    await page.getByRole('button', { name: 'Edit' }).click()
    await setMockPolicy(page, id, {
      description: 'Version 4 published by someone else.',
      version: 4,
      readConfirmationVersion: 4,
    })
    await page.getByRole('textbox', { name: /Summary/i }).fill('Conflicting edit.')
    await page.getByRole('button', { name: /Save|Publish/i }).first().click()
    await expect(page.getByRole('button', { name: 'Load latest' })).toBeVisible()
    await page.evaluate(() => sessionStorage.setItem('mock-delay:policy-read-list', '2500'))
    await page.getByRole('button', { name: 'Load latest' }).click()
    await page.getByRole('button', { name: 'Cancel' }).click()
    const discard = page.getByRole('button', { name: /Discard/i })
    if (await discard.isVisible().catch(() => false)) await discard.click()

    await expect(page.getByLabel('Policy text').getByText('Version 4 published by someone else.')).toBeVisible()
    await expect(page.getByText('3 of 3 people')).toHaveCount(0)

    // Sheet opens cleanly showing v4 (and never v3's Everyone state).
    await expect(page.getByText('0 of 3 people')).toBeVisible()
    await page.getByRole('button', { name: 'See who has not' }).click()
    await expect(sheet.getByText('Everyone has read version 3')).toHaveCount(0)
    await expect(sheet.getByText('Access reviews every quarter, version 4')).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Remind 3 people' })).toBeVisible()
  })

  test('when the report is newer than the policy after Remind, refreshes the policy list to version 4 with count and Remind button @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Access reviews every quarter', 'publish')
    const page = await team.as('owner')
    await setMockPolicy(page, id, {
      description: 'Version 3 text.',
      version: 3,
      readConfirmationRequired: true,
      readConfirmationVersion: 3,
    })
    const members = await getMockMemberIds(page, team.workspaceId)
    await seedMockReadConfirmation(page, {
      workspaceId: team.workspaceId,
      policyId: id,
      userId: members[0]!.userId,
      policyVersion: 3,
      confirmedAt: '2026-12-20T10:00:00Z',
    })

    await openPolicy(page, team, id)
    await expect(page.getByText('1 of 3 people')).toBeVisible()
    await page.getByRole('button', { name: 'See who has not' }).click()
    const sheet = page.getByRole('dialog', { name: 'Who has read this' })
    await expect(sheet.getByRole('button', { name: 'Remind 2 people' })).toBeVisible()

    // Another admin publishes version 4 while Remind fails; onSettled reloads the report as v4.
    await setMockPolicy(page, id, {
      description: 'Version 4 published elsewhere.',
      version: 4,
      readConfirmationVersion: 4,
    })
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-read-remind', 'offline'))
    await sheet.getByRole('button', { name: 'Remind 2 people' }).click()

    await expect(page.getByLabel('Policy text').getByText('Version 4 published elsewhere.')).toBeVisible()
    await expect(page.getByText('0 of 3 people')).toBeVisible()
    await expect(sheet.getByText('Access reviews every quarter, version 4')).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Remind 3 people' })).toBeVisible()
    await expect(sheet.getByText('We couldn’t load this list')).toHaveCount(0)
  })

  test('when the report is newer than a cached policy list on open, refreshes to version 4 with count and Remind button @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Access reviews every quarter', 'publish')
    const page = await team.as('owner')
    await setMockPolicy(page, id, {
      description: 'Version 3 text.',
      version: 3,
      readConfirmationRequired: true,
      readConfirmationVersion: 3,
    })
    const members = await getMockMemberIds(page, team.workspaceId)
    await seedMockReadConfirmation(page, {
      workspaceId: team.workspaceId,
      policyId: id,
      userId: members[0]!.userId,
      policyVersion: 3,
      confirmedAt: '2026-12-20T10:00:00Z',
    })

    // Warm the 30s policy list cache with version 3.
    await openPolicies(page, team)
    await expect(policyCard(page, 'Access reviews every quarter')).toBeVisible()

    // Someone else publishes version 4 before the owner opens the policy from the cached list.
    await setMockPolicy(page, id, {
      description: 'Version 4 published elsewhere.',
      version: 4,
      readConfirmationVersion: 4,
    })
    await policyCard(page, 'Access reviews every quarter').click()

    await expect(page.getByLabel('Policy text').getByText('Version 4 published elsewhere.')).toBeVisible()
    await expect(page.getByText('0 of 3 people')).toBeVisible()
    await page.getByRole('button', { name: 'See who has not' }).click()
    const sheet = page.getByRole('dialog', { name: 'Who has read this' })
    await expect(sheet.getByText('Access reviews every quarter, version 4')).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Remind 3 people' })).toBeVisible()
    await expect(sheet.getByText('We couldn’t load this list')).toHaveCount(0)
  })

  test('Try again recovers after one failed policy reload when the report is newer than the cached policy @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Access reviews every quarter', 'publish')
    const page = await team.as('owner')
    await setMockPolicy(page, id, {
      description: 'Version 3 text.',
      version: 3,
      readConfirmationRequired: true,
      readConfirmationVersion: 3,
    })
    const members = await getMockMemberIds(page, team.workspaceId)
    await seedMockReadConfirmation(page, {
      workspaceId: team.workspaceId,
      policyId: id,
      userId: members[0]!.userId,
      policyVersion: 3,
      confirmedAt: '2026-12-20T10:00:00Z',
    })

    // Warm the 30s policy list cache with version 3.
    await openPolicies(page, team)
    await expect(policyCard(page, 'Access reviews every quarter')).toBeVisible()

    // Publish version 4 and fail the policy list reload so the mismatch settles into error.
    await setMockPolicy(page, id, {
      description: 'Version 4 published elsewhere.',
      version: 4,
      readConfirmationVersion: 4,
    })
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policies', '1'))
    await policyCard(page, 'Access reviews every quarter').click()

    await page.getByRole('button', { name: 'See who has not' }).click()
    const sheet = page.getByRole('dialog', { name: 'Who has read this' })
    await expect(sheet.getByText('We couldn’t load this list')).toBeVisible()

    // Clear the policy reload failure and click Try again.
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:policies'))
    await sheet.getByRole('button', { name: 'Try again' }).click()

    await expect(page.getByLabel('Policy text').getByText('Version 4 published elsewhere.')).toBeVisible()
    await expect(page.getByText('0 of 3 people')).toBeVisible()
    await expect(sheet.getByText('Access reviews every quarter, version 4')).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Remind 3 people' })).toBeVisible()
  })
})

test.describe('policy read confirmation for the Owner on phone and accessibility', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage')

  test('renders readers bottom sheet on 390px phone with 44px button and no horizontal overflow @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('owner', 'Access reviews every quarter', 'publish')
    const page = await team.as('owner')
    await page.setViewportSize({ width: 390, height: 844 })
    await setMockPolicy(page, id, {
      description: 'Check access every quarter.',
      version: 3,
      readConfirmationRequired: true,
      readConfirmationVersion: 3,
    })

    await openPolicy(page, team, id)
    const seeButton = page.getByRole('button', { name: 'See who has not' })
    await seeButton.scrollIntoViewIfNeeded()
    await seeButton.click()

    const sheet = page.getByRole('dialog', { name: 'Who has read this' })
    await expect(sheet).toBeVisible()
    const remind = sheet.getByRole('button', { name: 'Remind 3 people' })
    const box = await remind.boundingBox()
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    expect(overflow).toBe(false)
  })

  for (const theme of ['light', 'dark'] as const) {
    test(`keeps heading order, time elements, and accessible switch in ${theme} @a11y`, async ({ team }) => {
      await team.setReview(false)
      const id = await team.createPolicy('owner', 'Accessible owner read policy', 'publish')
      const page = await team.as('owner')
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
      await setMockPolicy(page, id, {
        description: 'Plain text rule.',
        version: 2,
        readConfirmationRequired: true,
        readConfirmationVersion: 2,
      })
      const members = await getMockMemberIds(page, team.workspaceId)
      await seedMockReadConfirmation(page, {
        workspaceId: team.workspaceId,
        policyId: id,
        userId: members[0]!.userId,
        policyVersion: 2,
        confirmedAt: new Date().toISOString(),
      })

      await openPolicy(page, team, id)
      await expect(page.getByRole('switch', { name: 'Ask everyone to read this' })).toBeChecked()
      await page.getByRole('button', { name: 'See who has not' }).click()
      const sheet = page.getByRole('dialog', { name: 'Who has read this' })
      await expect(sheet.getByRole('heading', { level: 2, name: 'Who has read this' })).toBeVisible()
      await expect(sheet.locator('time[datetime]')).toHaveCount(1)
    })
  }
})
