import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { quickSettingsButton, quickSettingsMenu } from '../support/sidebar'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The font is bundled by the client; these run against the mock client.')

const THAI_FAMILY = /^Anuphan, Inter, ui-sans-serif, system-ui, -apple-system, (?:BlinkMacSystemFont|"system-ui"), "Segoe UI", sans-serif$/
const MONO_STARTS = /^Anuphan, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace$/
const thaiSample = 'นโยบายความปลอดภัย เปิด ปิด ถูกบล็อก ผ่าน ไม่ผ่าน ผู้ดูแลความปลอดภัย ระดับความรุนแรง'

function recordFontRequests(page: Page) {
  const requested: string[] = []
  page.on('request', (request) => {
    if (/\.woff2(\?|$)/i.test(request.url())) requested.push(request.url())
  })
  return requested
}

async function anuphanFaces(page: Page) {
  return page.evaluate(() => [...document.fonts]
    .filter((face) => face.family.replaceAll('"', '').includes('Anuphan'))
    .map((face) => face.status))
}

async function familyOf(locator: import('@playwright/test').Locator) {
  return locator.evaluate((element) => getComputedStyle(element).fontFamily)
}

/** Chromium's platform fonts say which face actually drew the characters of one element. */
async function fontProbe(page: Page) {
  const client = await page.context().newCDPSession(page)
  await client.send('DOM.enable')
  await client.send('CSS.enable')
  return async (selector: string) => {
    const { root } = await client.send('DOM.getDocument')
    const { nodeId } = await client.send('DOM.querySelector', { nodeId: root.nodeId, selector })
    const { fonts } = await client.send('CSS.getPlatformFontsForNode', { nodeId })
    return fonts.map((font) => ({ family: font.familyName, glyphs: font.glyphCount }))
  }
}

test.describe('Thai font (Anuphan)', () => {
  test('an English page keeps today’s font and requests no font file @regression', async ({ page }) => {
    const requested = recordFontRequests(page)
    await openMockWorkspace(page, { path: '/policies' })
    await page.waitForLoadState('networkidle')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

    const english = await page.evaluate(() => {
      const mono = document.createElement('span')
      mono.id = 'en-mono'
      mono.className = 'font-mono'
      mono.textContent = 'main'
      const sans = document.createElement('span')
      sans.id = 'en-sans'
      sans.className = 'font-sans'
      sans.textContent = 'main'
      document.body.append(mono, sans)
      return {
        lang: document.documentElement.lang,
        family: getComputedStyle(document.documentElement).fontFamily,
        headingSpacing: getComputedStyle(document.querySelector('h1')!).letterSpacing,
        mono: getComputedStyle(mono).fontFamily,
        sans: getComputedStyle(sans).fontFamily,
      }
    })
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))

    expect(english.lang).toBe('en')
    expect(english.family).toMatch(/^Inter, ui-sans-serif, system-ui, -apple-system, (?:BlinkMacSystemFont|"system-ui"), "Segoe UI", sans-serif$/)
    expect(parseFloat(english.headingSpacing)).toBeLessThan(0)
    expect(english.mono).not.toContain('Anuphan')
    expect(english.mono.startsWith('ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas')).toBe(true)
    expect(english.sans).not.toContain('Anuphan')
    expect(english.sans).not.toContain('Inter')
    expect(english.sans).toContain('"Segoe UI", Roboto')
    expect(await anuphanFaces(page)).toEqual(['unloaded'])
    expect(requested).toEqual([])
  })

  test('a Thai page loads Anuphan only when Thai text is shown, then uses it @regression', async ({ page }) => {
    const requested = recordFontRequests(page)
    await openMockWorkspace(page, { path: '/policies' })
    await page.waitForLoadState('networkidle')

    await page.evaluate(() => { document.documentElement.lang = 'th' })
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    // The Thai rules apply to the page, but no Thai character is drawn yet, so unicode-range holds the file back.
    expect(requested).toEqual([])
    expect(await anuphanFaces(page)).not.toContain('loaded')

    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await page.evaluate((text) => {
      const append = (tag: string, id: string, content?: string, className?: string) => {
        const element = document.createElement(tag)
        element.id = id
        if (content !== undefined) element.textContent = content
        if (className) element.className = className
        document.body.append(element)
        return element
      }
      append('p', 'thai-sample', text)
      append('h1', 'thai-heading', 'นโยบาย')
      append('code', 'thai-code', 'นโยบาย')
      append('button', 'thai-button', 'อนุมัติ')
      const input = append('input', 'thai-input') as HTMLInputElement
      input.value = 'นโยบาย'
      append('span', 'thai-font-mono', 'feature/KAN-126 · นโยบาย', 'font-mono')
      append('span', 'thai-font-mono-latin', 'feature/KAN-126', 'font-mono')
      const reference = append('span', 'mono-reference', 'feature/KAN-126')
      reference.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace'
      append('span', 'thai-font-sans', 'นโยบาย', 'font-sans')
      const pre = append('pre', 'thai-pre') as HTMLPreElement
      const preSpan = document.createElement('span')
      preSpan.id = 'thai-pre-span'
      preSpan.textContent = 'build ok · นโยบาย'
      pre.append(preSpan)
      const table = append('table', 'thai-diff', undefined, 'font-mono') as HTMLTableElement
      table.innerHTML = '<tbody><tr><td id="thai-diff-cell">+const policy = \'นโยบาย\'</td></tr></tbody>'
    }, thaiSample)

    await expect.poll(() => requested.length).toBe(1)
    expect(requested[0]).toMatch(/\/assets\/anuphan-thai-wght-[A-Za-z0-9_-]+\.woff2$/)
    expect(new URL(requested[0]).origin).toBe(new URL(page.url()).origin)
    await expect.poll(() => anuphanFaces(page)).toEqual(['loaded'])

    const style = await page.evaluate(() => {
      const read = (selector: string) => {
        const computed = getComputedStyle(document.querySelector(selector)!)
        return { family: computed.fontFamily, lineHeight: parseFloat(computed.lineHeight) / parseFloat(computed.fontSize), letterSpacing: computed.letterSpacing }
      }
      const root = getComputedStyle(document.documentElement)
      return {
        sample: read('#thai-sample'),
        heading: read('#thai-heading'),
        pageHeading: read('h1'),
        code: read('#thai-code'),
        button: read('#thai-button'),
        input: read('#thai-input'),
        mono: read('#thai-font-mono'),
        sans: read('#thai-font-sans'),
        pre: read('#thai-pre'),
        preSpan: read('#thai-pre-span'),
        diffTable: read('#thai-diff'),
        diffCell: read('#thai-diff-cell'),
        rootLineHeight: parseFloat(root.lineHeight) / parseFloat(root.fontSize),
        leadingXs: root.getPropertyValue('--leading-xs').trim(),
        leadingBase: root.getPropertyValue('--leading-base').trim(),
      }
    })
    expect(style.sample.family).toMatch(THAI_FAMILY)
    expect(style.sample.lineHeight).toBeGreaterThanOrEqual(1.5)
    expect(style.sample.letterSpacing).toBe('normal')
    expect(style.rootLineHeight).toBeGreaterThanOrEqual(1.5)
    expect(style.leadingXs).toBe('20px')
    expect(style.leadingBase).toBe('24px')
    // Headings get extra room and lose their negative tracking, including the app's own title.
    expect(style.heading.family).toMatch(THAI_FAMILY)
    expect(style.heading.lineHeight).toBeGreaterThanOrEqual(1.38)
    expect(style.heading.letterSpacing).toBe('normal')
    expect(style.pageHeading.family).toMatch(THAI_FAMILY)
    expect(style.pageHeading.lineHeight).toBeGreaterThanOrEqual(1.38)
    expect(style.pageHeading.letterSpacing).toBe('normal')
    expect(style.button.family).toMatch(THAI_FAMILY)
    expect(style.input.family).toMatch(THAI_FAMILY)

    // Monospace stays monospace for Latin, with Anuphan first for Thai.
    for (const mono of [style.code, style.mono, style.pre, style.preSpan, style.diffTable, style.diffCell]) {
      expect(mono.family).toMatch(MONO_STARTS)
    }
    expect(style.sans.family).toMatch(THAI_FAMILY)

    const probe = await fontProbe(page)
    const reference = await probe('#mono-reference')
    expect(reference.length).toBeGreaterThan(0)
    expect(reference.every((font) => font.family !== 'Anuphan')).toBe(true)
    const referenceFamilies = new Set(reference.map((font) => font.family))

    // Latin glyphs in a .font-mono element use the same monospace face as a plain ui-monospace reference.
    const monoLatin = await probe('#thai-font-mono-latin')
    expect(monoLatin.some((font) => font.family === 'Anuphan')).toBe(false)
    expect(monoLatin.every((font) => referenceFamilies.has(font.family))).toBe(true)
    for (const selector of ['#thai-sample', '#thai-font-mono', '#thai-font-sans', '#thai-pre-span', '#thai-diff-cell']) {
      const used = await probe(selector)
      expect(used.some((font) => font.family === 'Anuphan' && font.glyphs > 0), `${selector} draws Thai with Anuphan`).toBe(true)
    }
    for (const selector of ['#thai-font-mono', '#thai-pre-span', '#thai-diff-cell']) {
      const used = await probe(selector)
      expect(used.some((font) => referenceFamilies.has(font.family) && font.glyphs > 0), `${selector} keeps monospace for Latin`).toBe(true)
    }
  })

  test('headings, buttons, inputs and portal menus and dialogs use the Thai family @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await page.evaluate(() => { document.documentElement.lang = 'th' })
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const pageStuff = await page.evaluate(() => ({
      heading: getComputedStyle(document.querySelector('h1')!).fontFamily,
      button: getComputedStyle(document.querySelector('button[aria-label="Toggle sidebar"], button[title="Toggle sidebar"]') ?? [...document.querySelectorAll('button')].find((button) => button.textContent?.includes('Toggle sidebar'))!).fontFamily,
    }))
    expect(pageStuff.heading).toMatch(THAI_FAMILY)
    expect(pageStuff.button).toMatch(THAI_FAMILY)

    await quickSettingsButton(page).click()
    const menu = quickSettingsMenu(page)
    await expect(menu).toBeVisible()
    expect(await familyOf(menu)).toMatch(THAI_FAMILY)

    await menu.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    const dialog = settingsDialog(page)
    await expect(dialog).toBeVisible()
    expect(await familyOf(dialog)).toMatch(THAI_FAMILY)
    expect(await familyOf(dialog.getByRole('heading').first())).toMatch(THAI_FAMILY)
    expect(await familyOf(dialog.getByRole('button', { name: 'Close settings' }).first())).toMatch(THAI_FAMILY)
    await dialog.getByRole('tab', { name: 'Appearance', exact: true }).click()
    const radio = dialog.getByRole('radio').first()
    await expect(radio).toBeVisible()
    expect(await familyOf(radio)).toMatch(THAI_FAMILY)
  })
})
