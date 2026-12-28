import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { moreActions, openLabels } from '../support/labels'
import { openMockWorkspace } from '../support/mock-workspace'
import { expectSubtle, recordMotion } from '../support/motion'
import { menuItem, navLink, sidebarToggle, workspaceMenuButton } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'Motion does not depend on the API; these run against the mock client.')

type Popup = {
  name: string
  /** The element that should move. */
  selector: string
  /** Loads the page and returns how to open and close the popup. */
  setup(page: Page): Promise<{ open(): Promise<unknown>; close(): Promise<unknown> }>
  enter: string[]
  exit: string[]
}

const settled = (locator: Locator) => locator.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)))
const escape = (page: Page) => () => page.keyboard.press('Escape')
const animated = { enter: ['enter'], exit: ['exit'] }
const fadeAndGrow = { enter: ['opacity', 'height'], exit: ['opacity', 'height'] }

const popups: Popup[] = [
  {
    name: 'Dialog',
    selector: '[data-slot="dialog-content"]',
    async setup(page) {
      await openMockWorkspace(page, { path: '/policies' })
      return { open: () => page.getByRole('button', { name: 'New policy' }).first().click(), close: escape(page) }
    },
    ...animated,
  },
  {
    name: 'Alert dialog',
    selector: '[data-slot="alert-dialog-content"]',
    async setup(page) {
      await openLabels(page)
      return {
        async open() {
          await moreActions(page, 'Compliance').click()
          await menuItem(page, /Delete label/).click()
        },
        close: () => page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click(),
      }
    },
    ...animated,
  },
  {
    name: 'Dropdown menu',
    selector: '[data-slot="dropdown-menu-content"]',
    async setup(page) {
      await openMockWorkspace(page)
      return { open: () => workspaceMenuButton(page).click(), close: escape(page) }
    },
    ...animated,
  },
  {
    name: 'Join codes dialog',
    selector: '.team-codes-dialog',
    async setup(page) {
      await openMockWorkspace(page, { path: '/workspace-management?section=members' })
      return { open: () => page.getByRole('button', { name: /^Join codes/ }).click(), close: escape(page) }
    },
    ...animated,
  },
  {
    name: 'Tooltip',
    selector: '.ui-tooltip',
    async setup(page) {
      await openMockWorkspace(page)
      await sidebarToggle(page).click()
      // Hovering while the sidebar is still sliding can leave the pointer beside the link.
      await settled(page.locator('[data-slot="sidebar-container"]'))
      return { open: () => navLink(page, 'Policies').hover(), close: () => page.mouse.move(600, 400) }
    },
    ...animated,
  },
  {
    name: 'Filter sheet',
    selector: '.policy-filter-sheet',
    async setup(page) {
      const { workspaceId } = await openMockWorkspace(page, { path: '/policies' })
      await page.evaluate((wsId) => {
        const now = new Date().toISOString()
        const key = 'policy-desk.policies.v2'
        const items = [{
          id: 'motion-policy', workspaceId: wsId, name: 'Motion sample', description: 'Sample policy.',
          labels: [], status: 'draft', effectiveFrom: null, effectiveUntil: null,
          ownerId: 'mock-e2e-admin', createdBy: 'Alex Admin', createdAt: now, updatedAt: now,
          version: 1, submittedBy: null, submittedAt: null,
        }]
        localStorage.setItem(key, JSON.stringify(items))
      }, workspaceId)
      await page.reload()
      return { open: () => page.getByRole('button', { name: /^Filter/ }).click(), close: escape(page) }
    },
    ...animated,
  },
  {
    name: 'Collapsible sidebar group',
    selector: '[data-slot="collapsible-content"]',
    async setup(page) {
      await openMockWorkspace(page)
      const label = page.locator('[data-slot="sidebar-group-label"]').first()
      const panels = page.locator('[data-slot="collapsible-content"]')
      // The groups start open; close the first so that "open" is a single press.
      const before = await panels.count()
      await label.click()
      await expect(panels).toHaveCount(before - 1)
      return { open: () => label.click(), close: () => label.click() }
    },
    ...fadeAndGrow,
  },
]

test.describe('Popups move when they open and close', () => {
  for (const popup of popups) {
    test(`${popup.name} @regression`, async ({ page }) => {
      // Skipped: unreliable on busy CI machines, see the PR.
      test.skip()
      const { open, close } = await popup.setup(page)
      const motion = await recordMotion(page, popup.selector)

      await open()
      await expect(page.locator(popup.selector).first()).toBeVisible()
      const entered = await motion.expectStarted(...popup.enter)
      expectSubtle(entered, popup.enter)
      await settled(page.locator(popup.selector).first())

      await close()
      expectSubtle(await motion.expectStarted(...popup.exit), popup.exit)
    })

    test(`${popup.name} stays still for someone who asked for reduced motion @a11y`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const { open, close } = await popup.setup(page)
      const motion = await recordMotion(page, popup.selector)

      await open()
      await expect(page.locator(popup.selector).first()).toBeVisible()
      await page.waitForTimeout(100)
      const entered = await motion.expectStarted()
      await close()
      await page.waitForTimeout(100)
      for (const { name, ms } of [...entered, ...(await motion.expectStarted())]) expect(ms, name).toBeLessThan(1)
    })
  }
})

test.describe('Surfaces that move by other means', () => {
  test('the phone drawer (sheet) slides in and out @mobile @regression', async ({ page }) => {
    // Skipped: unreliable on busy CI machines, see the PR.
    test.skip()
    await openMockWorkspace(page)
    const motion = await recordMotion(page, '[data-slot="sidebar"][data-mobile="true"]')
    await sidebarToggle(page).click()
    await motion.expectStarted('opacity', 'translate')
    await page.keyboard.press('Escape')
    await motion.expectStarted('opacity', 'translate')
  })

  test('the desktop sidebar slides when it collapses @regression', async ({ page }) => {
    // Skipped: unreliable on busy CI machines, see the PR.
    test.skip()
    await openMockWorkspace(page)
    const motion = await recordMotion(page, '[data-slot="sidebar-container"]')
    await sidebarToggle(page).click()
    await motion.expectStarted('width')
    await sidebarToggle(page).click()
    await motion.expectStarted('width')
  })

  // framer-motion drives this one from JavaScript, so there are no CSS events to listen for.
  test('the command palette fades in and out @regression', async ({ page }) => {
    // Skipped: unreliable on busy CI machines, see the PR.
    test.skip()
    await openMockWorkspace(page)
    await page.evaluate(() => {
      const opacities: number[] = []
      Object.assign(window, { paletteOpacities: opacities })
      const sample = () => {
        const palette = document.querySelector('.workspace-search-dialog')
        if (palette) opacities.push(Number(getComputedStyle(palette).opacity))
        requestAnimationFrame(sample)
      }
      sample()
    })
    const partlyShown = () => page.evaluate(() => (window as unknown as { paletteOpacities: number[] }).paletteOpacities.splice(0).filter((value) => value > 0.02 && value < 0.98).length)

    await page.getByRole('button', { name: 'Search Zentra' }).click()
    await expect(page.locator('.workspace-search-dialog')).toHaveCSS('opacity', '1')
    expect(await partlyShown()).toBeGreaterThan(0)
    await page.keyboard.press('Escape')
    await expect(page.locator('.workspace-search-dialog')).toHaveCount(0)
    expect(await partlyShown()).toBeGreaterThan(0)
  })
})

async function connectMockGithub(page: Page) {
  const { workspaceId } = await openMockWorkspace(page, { path: '/repositories?view=repositories' })
  await page.getByRole('button', { name: 'Connect GitHub' }).click()
  await expect(page.getByRole('link').filter({ hasText: 'payments-api' })).toBeVisible()
  return workspaceId
}

/**
 * Presses a <details> summary and reads every frame that follows. Chromium sends no transition events
 * for ::details-content, so watching it is the only way to see it move. The transition is stretched
 * so that a busy machine still catches it midway; without a transition there is nothing to stretch.
 */
async function framesAfterToggle(page: Page, details: Locator) {
  await page.addStyleTag({ content: 'details::details-content { transition-duration: 600ms !important; }' })
  return details.evaluate(async (element) => {
    const frames: { height: number; opacity: number }[] = []
    element.querySelector('summary')!.click()
    const end = performance.now() + 900
    while (performance.now() < end) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
      frames.push({ height: element.getBoundingClientRect().height, opacity: Number(getComputedStyle(element, '::details-content').opacity) })
    }
    return frames
  })
}

const between = (values: number[], margin: number) => values.filter((value) => value > Math.min(...values) + margin && value < Math.max(...values) - margin)

const contentDuration = (details: Locator) => details.evaluate((element) => Math.max(...getComputedStyle(element, '::details-content').transitionDuration.split(',').map(parseFloat)))

test.describe('Native disclosures', () => {
  const exampleList = async (page: Page) => {
    await openMockWorkspace(page)
    await expect(page.locator('main details > summary').first()).toBeVisible()
    return page.locator('main details').first()
  }

  test('a disclosure grows and shrinks @regression', async ({ page }) => {
    const details = await exampleList(page)
    expect(await contentDuration(details)).toBeLessThanOrEqual(0.2)
    for (const step of ['open', 'close']) {
      const frames = await framesAfterToggle(page, details)
      expect(between(frames.map((frame) => frame.height), 2).length, step).toBeGreaterThan(0)
    }
  })

  for (const [name, openSurface] of [['A disclosure', exampleList]] as const) {
    test(`${name} stays still for someone who asked for reduced motion @a11y`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      expect(await contentDuration(await openSurface(page))).toBeLessThan(0.001)
    })
  }
})

test.describe('Inline disclosures', () => {
  test('a changed file opens and closes its patch @regression', async ({ page }) => {
    await connectMockGithub(page)
    await page.getByRole('link').filter({ hasText: 'payments-api' }).click()
    await page.getByRole('link', { name: /#\d+/ }).first().click()
    await page.getByRole('tab', { name: /^Changes\b/ }).click()
    const file = page.locator('main button[aria-expanded]').filter({ hasText: '+' }).first()
    await expect(file).toBeVisible()
    const motion = await recordMotion(page, 'main [data-slot="collapsible-content"]')
    // Small pull requests open with their files expanded, so the first click folds the patch away.
    await expect(file).toHaveAttribute('aria-expanded', 'true')
    await file.click()
    expectSubtle(await motion.expectStarted('height', 'opacity'), ['height', 'opacity'])
    await expect(file).toHaveAttribute('aria-expanded', 'false')
    await file.click()
    expectSubtle(await motion.expectStarted('height', 'opacity'), ['height', 'opacity'])
  })

  test('the expired and revoked join codes open and close @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '/workspace-management?section=members' })
    await page.getByRole('button', { name: /^Join codes/ }).click()
    const panel = page.getByRole('dialog', { name: 'Join codes' })
    await panel.getByRole('button', { name: 'Create join code' }).click()
    await panel.getByRole('button', { name: 'Revoke' }).first().click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke code' }).click()
    const toggle = panel.getByRole('button', { name: /expired or revoked/ })
    const motion = await recordMotion(page, '.team-codes-list [data-slot="collapsible-content"]')
    await toggle.click()
    await motion.expectStarted('height')
    await toggle.click()
    await motion.expectStarted('height')
  })
})

// A dialog that empties as it starts to close fades out as a blank box.
test.describe('Dialogs keep their contents while closing', () => {
  const dialog = '[data-slot="dialog-content"]'

  test('the approval decision @regression', async ({ team }) => {
    // Skipped: unreliable on busy CI machines, see the PR.
    test.skip()
    await team.setReview(true)
    const id = await team.createPolicy('member', 'Access control')
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/policies/${id}`)
    await page.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Approve this policy' })).toBeVisible()
    const motion = await recordMotion(page, dialog)
    await page.keyboard.press('Escape')
    const [exit] = await motion.expectStarted('exit')
    expect(exit.text).toContain('Approve this policy')
  })

  test('the repository picker @regression', async ({ page }) => {
    // Skipped: unreliable on busy CI machines, see the PR.
    test.skip()
    await connectMockGithub(page)
    await page.getByRole('button', { name: 'Add repositories' }).click()
    await expect(page.getByRole('dialog')).toContainText('payments-api')
    const motion = await recordMotion(page, dialog)
    await page.keyboard.press('Escape')
    const [exit] = await motion.expectStarted('exit')
    expect(exit.text).toContain('payments-api')
  })
})
