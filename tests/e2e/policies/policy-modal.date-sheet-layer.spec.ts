import { openNewPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'mock client verification')

test('the phone date sheet opens above the policy editor and Done is clickable @mobile @regression', async ({ page, team }) => {
  await team.as('admin')
  const dialog = await openNewPolicy(page, team, 'Layered dates')
  await dialog.getByRole('radio', { name: /Between two dates/ }).check()
  await dialog.getByRole('button', { name: /Choose start and end dates|choose end date/ }).click()

  const sheet = page.getByRole('dialog', { name: 'Choose dates' })
  const done = sheet.getByRole('button', { name: 'Done' })
  await expect(done).toBeVisible()
  // Whatever is painted at the middle of Done must be Done itself, not the editor behind the sheet.
  const onTop = await done.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    return Boolean(hit && element.contains(hit))
  })
  expect(onTop).toBe(true)
  await done.click()
  await expect(sheet).toBeHidden()
})
