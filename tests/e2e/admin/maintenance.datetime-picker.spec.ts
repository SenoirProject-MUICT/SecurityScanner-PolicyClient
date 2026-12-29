import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Maintenance admin UI runs in the mock project.')
test.use({ locale: 'en-US', timezoneId: 'Asia/Bangkok' })

test.describe('DateTimePicker in Maintenance mode (desktop)', () => {
  test('picks a date, clicks hour and minute columns without closing, and saves @regression', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-01-18T03:00:00Z'))
    await seedPlatform(page, { owner: true, maintenance: { backAt: null } })
    await openMockWorkspace(page, { path: '?settings=admin-maintenance', shell: false })

    const dialog = settingsDialog(page)
    const trigger = dialog.getByRole('button', { name: /Back around: Choose date & time/ })
    await trigger.click()

    const picker = page.getByRole('dialog', { name: 'Choose date and time' })
    await expect(picker).toBeVisible()

    // Select a calendar day; popover remains open for time selection
    await picker.getByRole('grid', { name: 'January 2027' }).getByRole('button', { name: /January 24th/ }).click()
    await expect(picker).toBeVisible()

    // Click hour 14 and minute 30; popover remains open
    const hours = picker.getByRole('group', { name: 'Hour' })
    const minutes = picker.getByRole('group', { name: 'Minute' })
    await hours.getByRole('button', { name: '14', exact: true }).click()
    await expect(picker).toBeVisible()
    await expect(hours.getByRole('button', { name: '14', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await minutes.getByRole('button', { name: '30', exact: true }).click()
    await expect(picker).toBeVisible()
    await expect(minutes.getByRole('button', { name: '30', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(picker.getByRole('textbox', { name: /Time/ })).toHaveValue('14:30')

    await picker.getByRole('button', { name: 'Done' }).click()
    await expect(picker).toBeHidden()
    await expect(dialog.getByRole('button', { name: /Back around: Jan 24, 2027 · 14:30/ })).toBeFocused()

    await dialog.getByRole('button', { name: 'Save page' }).click()
    await expect(page.getByText('Maintenance page saved.', { exact: true })).toBeAttached()
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('zentra.mock.platform.maintenance') ?? '{}'))
    expect(stored.backAt).toBe('2027-01-24T07:30:00.000Z')
  })

  test('typing a custom exact minute like 09:17 is preserved when changing hour @regression', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-01-18T03:00:00Z'))
    await seedPlatform(page, { owner: true, maintenance: { backAt: '2027-01-22T02:00:00.000Z' } })
    await openMockWorkspace(page, { path: '?settings=admin-maintenance', shell: false })

    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: /Back around: Jan 22, 2027 · 09:00/ }).click()
    const picker = page.getByRole('dialog', { name: 'Choose date and time' })

    const timeInput = picker.getByRole('textbox', { name: /Time/ })
    await timeInput.fill('09:17')
    await picker.getByRole('group', { name: 'Hour' }).getByRole('button', { name: '16', exact: true }).click()
    await expect(timeInput).toHaveValue('16:17')
    await picker.getByRole('button', { name: 'Done' }).click()

    await expect(dialog.getByRole('button', { name: /Back around: Jan 22, 2027 · 16:17/ })).toBeVisible()
    await dialog.getByRole('button', { name: 'Save page' }).click()
    await expect(page.getByText('Maintenance page saved.', { exact: true })).toBeAttached()
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('zentra.mock.platform.maintenance') ?? '{}'))
    expect(stored.backAt).toBe('2027-01-22T09:17:00.000Z')
  })

  test('supports keyboard arrow navigation inside Hour and Minute columns @regression', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-01-18T03:00:00Z'))
    await seedPlatform(page, { owner: true, maintenance: { backAt: '2027-01-22T08:30:00.000Z' } })
    await openMockWorkspace(page, { path: '?settings=admin-maintenance', shell: false })

    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: /Back around: Jan 22, 2027 · 15:30/ }).click()
    const picker = page.getByRole('dialog', { name: 'Choose date and time' })

    const hour15 = picker.getByRole('group', { name: 'Hour' }).getByRole('button', { name: '15', exact: true })
    await hour15.focus()
    await page.keyboard.press('ArrowDown')
    await expect(picker.getByRole('group', { name: 'Hour' }).getByRole('button', { name: '16', exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(picker.getByRole('textbox', { name: /Time/ })).toHaveValue('16:30')

    await page.keyboard.press('Home')
    await expect(picker.getByRole('group', { name: 'Hour' }).getByRole('button', { name: '00', exact: true })).toBeFocused()

    const min30 = picker.getByRole('group', { name: 'Minute' }).getByRole('button', { name: '30', exact: true })
    await min30.focus()
    await page.keyboard.press('ArrowUp')
    await expect(picker.getByRole('group', { name: 'Minute' }).getByRole('button', { name: '25', exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(picker.getByRole('textbox', { name: /Time/ })).toHaveValue('16:25')

    await page.keyboard.press('End')
    await expect(picker.getByRole('group', { name: 'Minute' }).getByRole('button', { name: '55', exact: true })).toBeFocused()
  })

  test('typing or pasting a valid time with no date selected assigns today and enables Save @regression', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-01-18T03:00:00Z'))
    await seedPlatform(page, { owner: true, maintenance: { backAt: null } })
    await openMockWorkspace(page, { path: '?settings=admin-maintenance', shell: false })

    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: /Back around: Choose date & time/ }).click()
    const picker = page.getByRole('dialog', { name: 'Choose date and time' })
    const timeInput = picker.getByRole('textbox', { name: /Time/ })

    await timeInput.fill('09:17')
    await picker.getByRole('button', { name: 'Done' }).click()
    await expect(dialog.getByRole('button', { name: /Back around: Jan 18, 2027 · 09:17/ })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Save page' })).toBeVisible()

    // Clear and verify pasting a valid time without selecting a date works identically
    await dialog.getByRole('button', { name: 'Clear return date and time' }).click()
    await dialog.getByRole('button', { name: /Back around: Choose date & time/ }).click()
    await timeInput.focus()
    await timeInput.evaluate((el) => {
      const dt = new DataTransfer()
      dt.setData('text/plain', '14:25')
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    })
    await picker.getByRole('button', { name: 'Done' }).click()
    await expect(dialog.getByRole('button', { name: /Back around: Jan 18, 2027 · 14:25/ })).toBeVisible()

    await dialog.getByRole('button', { name: 'Save page' }).click()
    await expect(page.getByText('Maintenance page saved.', { exact: true })).toBeAttached()
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('zentra.mock.platform.maintenance') ?? '{}'))
    expect(stored.backAt).toBe('2027-01-18T07:25:00.000Z')
  })
})

test.describe('DateTimePicker in Maintenance mode (phone sheet)', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('opens a bottom sheet above settings with 44px touch targets and clickable hour/minute columns @mobile @regression', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-01-18T03:00:00Z'))
    await seedPlatform(page, { owner: true, maintenance: { backAt: '2027-01-22T08:30:00.000Z' } })
    await openMockWorkspace(page, { path: '?settings=admin-maintenance', shell: false })

    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: /Back around: Jan 22, 2027 · 15:30/ }).click()

    const sheet = page.getByRole('dialog', { name: 'Choose date and time' })
    await expect(sheet).toBeVisible()

    // Ensure sheet has no horizontal overflow on 390px phone
    const sheetBox = await sheet.boundingBox()
    expect(sheetBox).not.toBeNull()
    expect(sheetBox!.width).toBeLessThanOrEqual(390)

    // Done button must be on top (not obscured by the settings overlay) once the sheet finishes entering
    const done = sheet.getByRole('button', { name: 'Done' })
    await expect.poll(() =>
      done.evaluate((element) => {
        const box = element.getBoundingClientRect()
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        return Boolean(hit && element.contains(hit))
      }),
    ).toBe(true)

    // Touch targets on phone should be at least 44px tall
    const hourBtn = sheet.getByRole('group', { name: 'Hour' }).getByRole('button', { name: '10', exact: true })
    await hourBtn.click()
    const hourBox = await hourBtn.boundingBox()
    expect(hourBox!.height).toBeGreaterThanOrEqual(44)
    await expect(sheet).toBeVisible()

    const minBtn = sheet.getByRole('group', { name: 'Minute' }).getByRole('button', { name: '45', exact: true })
    await minBtn.click()
    const minBox = await minBtn.boundingBox()
    expect(minBox!.height).toBeGreaterThanOrEqual(44)
    await expect(sheet).toBeVisible()

    await done.click()
    await expect(sheet).toBeHidden()
    await expect(dialog.getByRole('button', { name: /Back around: Jan 22, 2027 · 10:45/ })).toBeVisible()

    // Clear works on phone too
    await dialog.getByRole('button', { name: 'Clear return date and time' }).click()
    await expect(dialog.getByRole('button', { name: /Back around: Choose date & time/ })).toBeVisible()
  })
})
