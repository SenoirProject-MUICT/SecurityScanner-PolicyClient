import type { Locator, Page } from '@playwright/test'
import { downloadButton, openAuditLog } from '../support/audit-log'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedMock } from '../support/seed-mock'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Motion is drawn by the client.')

const triggers: Record<string, (page: Page) => Promise<Locator>> = {
  async dialog(page) {
    const { workspaceId } = await seedMock(page, 'rich')
    await page.goto(`/${workspaceId}/workspace-management?section=danger`)
    return page.getByRole('button', { name: 'Transfer ownership', exact: true })
  },
  async popover(page) {
    await openAuditLog(page)
    return downloadButton(page)
  },
  async 'alert-dialog'(page) {
    const { workspaceId } = await seedMock(page, 'rich')
    await page.goto(`/${workspaceId}/policies`)
    return page.getByRole('menuitem', { name: /delete/i })
  },
  async 'dropdown-menu'(page) {
    await openMockWorkspace(page)
    return page.getByRole('button', { name: 'Quick settings' })
  },
  async select(page) {
    const { workspaceId } = await seedMock(page, 'rich')
    await page.goto(`/${workspaceId}/workspace-management?section=danger`)
    await page.getByRole('button', { name: 'Transfer ownership', exact: true }).click()
    return page.getByRole('combobox', { name: 'New owner' })
  },
}

for (const [story, setup] of Object.entries(triggers)) {
  test(`${story} uses a faster, interruptible exit and respects reduced motion @regression`, async ({ page }) => {
    const trigger = await setup(page)
    const open = async () => {
      if (story === 'alert-dialog') await page.getByRole('button', { name: /^More actions for/ }).first().click()
      await trigger.click()
    }
    const popup = page.locator(`[data-slot="${story}-content"]`)

    await open()
    await expect(popup).toHaveCSS('transition-duration', '0.18s')
    await expect(popup).toHaveCSS('transition-timing-function', 'cubic-bezier(0.16, 1, 0.3, 1)')
    await expect(popup).toHaveCSS('animation-name', 'none')

    // Observe the ending style synchronously, before the popup can unmount.
    await popup.evaluate((element) => {
      const observer = new MutationObserver(() => {
        if (!element.hasAttribute('data-ending-style')) return
        document.body.dataset.exitDuration = getComputedStyle(element).transitionDuration
        document.body.dataset.exitEasing = getComputedStyle(element).transitionTimingFunction
        observer.disconnect()
      })
      observer.observe(element, { attributes: true, attributeFilter: ['data-ending-style'] })
    })
    await page.keyboard.press('Escape')
    await expect(page.locator('body')).toHaveAttribute('data-exit-duration', '0.12s')
    await expect(page.locator('body')).toHaveAttribute('data-exit-easing', 'ease-in')
    await expect(popup).toBeHidden()

    await page.emulateMedia({ reducedMotion: 'reduce' })
    await open()
    await expect(popup).toHaveCSS('transition-property', 'none')
  })
}

test('reopens a popover while its exit transition is running @regression', async ({ page }) => {
  await openAuditLog(page)
  const trigger = downloadButton(page)
  const popup = page.locator('[data-slot="popover-content"]')
  await trigger.click()
  await expect(popup).toBeVisible()
  await expect(popup).toHaveCSS('opacity', '1')

  await trigger.evaluate((button) => {
    const content = document.querySelector('[data-slot="popover-content"]')!
    function reopen(event: Event) {
      if (event.target !== content || !content.hasAttribute('data-ending-style')) return
      content.removeEventListener('transitionrun', reopen)
      content.setAttribute('data-reopened-during-exit', '')
      button.click()
    }
    content.addEventListener('transitionrun', reopen)
  })
  await page.keyboard.press('Escape')
  await expect(popup).toHaveAttribute('data-reopened-during-exit', '')
  await expect(popup).toHaveAttribute('data-open', '')
  await expect(popup).toHaveCSS('opacity', '1')
})
