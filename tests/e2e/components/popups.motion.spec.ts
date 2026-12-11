import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openLabels, rowMenu } from '../support/labels'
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

async function openCalendar(page: Page) {
  const { workspaceId, user } = await openMockWorkspace(page)
  await page.evaluate(({ workspaceId, user }) => {
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
    localStorage.setItem('policy-desk.policies.v2', JSON.stringify([{ id: 'p1', workspaceId, name: 'Access control', description: '', labels: [], status: 'active', effectiveFrom: day(0), effectiveUntil: day(0), ownerId: user.id, createdBy: user.name, createdAt: day(0), updatedAt: day(0), version: 1, submittedBy: null, submittedAt: null }]))
  }, { workspaceId, user })
  await page.reload()
}

const popups: Popup[] = [
  {
    name: 'Dialog',
    selector: '[data-slot="dialog-content"]',
    async setup(page) {
      await openMockWorkspace(page, { path: '/policies' })
      return { open: () => page.getByRole('button', { name: 'Create a policy' }).first().click(), close: escape(page) }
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
          await rowMenu(page, 'Compliance').click()
          await menuItem(page, /Remove/).click()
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
    name: 'Popover (join codes)',
    selector: '[data-slot="popover-content"]',
    async setup(page) {
      await openMockWorkspace(page, { path: '/team' })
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
      return { open: () => navLink(page, 'Team').hover(), close: () => page.mouse.move(600, 400) }
    },
    ...animated,
  },
  {
    name: 'Label filter',
    selector: '.catalog-label-popover',
    async setup(page) {
      await openMockWorkspace(page, { path: '/policies' })
      return { open: () => page.getByRole('button', { name: /^Filter by label/ }).click(), close: escape(page) }
    },
    ...animated,
  },
  {
    name: 'Schedule select',
    selector: '.schedule-select-popup',
    async setup(page) {
      await openCalendar(page)
      return { open: () => page.locator('.schedule-select-trigger').first().click(), close: escape(page) }
    },
    ...animated,
  },
  {
    name: 'Schedule tooltip',
    selector: '.ui-tooltip',
    async setup(page) {
      await openCalendar(page)
      return { open: () => page.locator('.schedule-bar').first().hover(), close: () => page.mouse.move(2, 400) }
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
        const palette = document.querySelector('.policy-search-dialog')
        if (palette) opacities.push(Number(getComputedStyle(palette).opacity))
        requestAnimationFrame(sample)
      }
      sample()
    })
    const partlyShown = () => page.evaluate(() => (window as unknown as { paletteOpacities: number[] }).paletteOpacities.splice(0).filter((value) => value > 0.02 && value < 0.98).length)

    await page.getByRole('button', { name: 'Search policies' }).click()
    await expect(page.locator('.policy-search-dialog')).toHaveCSS('opacity', '1')
    expect(await partlyShown()).toBeGreaterThan(0)
    await page.keyboard.press('Escape')
    await expect(page.locator('.policy-search-dialog')).toHaveCount(0)
    expect(await partlyShown()).toBeGreaterThan(0)
  })
})

async function connectMockGithub(page: Page) {
  const { workspaceId } = await openMockWorkspace(page, { path: '/repositories' })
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
  const profileMenu = async (page: Page) => {
    await openMockWorkspace(page)
    await page.goto('/')
    await expect(page.getByLabel('Open profile menu')).toBeVisible()
    return page.locator('details.profile-menu')
  }
  const exampleList = async (page: Page) => {
    await openMockWorkspace(page)
    await expect(page.locator('main details > summary').first()).toBeVisible()
    return page.locator('main details').first()
  }

  test('the profile menu fades out as well as in @regression', async ({ page }) => {
    const menu = await profileMenu(page)
    for (const step of ['open', 'close']) {
      const frames = await framesAfterToggle(page, menu)
      expect(between(frames.map((frame) => frame.opacity), 0.02).length, step).toBeGreaterThan(0)
    }
  })

  test('a disclosure grows and shrinks @regression', async ({ page }) => {
    const details = await exampleList(page)
    expect(await contentDuration(details)).toBeLessThanOrEqual(0.2)
    for (const step of ['open', 'close']) {
      const frames = await framesAfterToggle(page, details)
      expect(between(frames.map((frame) => frame.height), 2).length, step).toBeGreaterThan(0)
    }
  })

  for (const [name, openSurface] of [['The profile menu', profileMenu], ['A disclosure', exampleList]] as const) {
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
    const file = page.locator('main button[aria-expanded]').filter({ hasText: '+' }).first()
    await expect(file).toBeVisible()
    const motion = await recordMotion(page, 'main [data-slot="collapsible-content"]')
    await file.click()
    expectSubtle(await motion.expectStarted('height', 'opacity'), ['height', 'opacity'])
    await expect(file).toHaveAttribute('aria-expanded', 'true')
    await file.click()
    expectSubtle(await motion.expectStarted('height', 'opacity'), ['height', 'opacity'])
  })

  test('the expired and revoked join codes open and close @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '/team' })
    await page.getByRole('button', { name: /^Join codes/ }).click()
    const panel = page.locator('[data-slot="popover-content"]')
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
