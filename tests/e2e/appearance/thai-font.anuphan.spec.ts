import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'The font is bundled by the client; these run against the mock client.')

const thaiSample = 'นโยบายความปลอดภัย เปิด ปิด ถูกบล็อก ผ่าน ไม่ผ่าน ผู้ดูแลความปลอดภัย ระดับความรุนแรง'

function recordFontRequests(page: import('@playwright/test').Page) {
  const requested: string[] = []
  page.on('request', (request) => {
    if (/\.woff2(\?|$)/i.test(request.url())) requested.push(request.url())
  })
  return requested
}

async function anuphanFaces(page: import('@playwright/test').Page) {
  return page.evaluate(() => [...document.fonts]
    .filter((face) => face.family.replaceAll('"', '').includes('Anuphan'))
    .map((face) => face.status))
}

test.describe('Thai font (Anuphan)', () => {
  test('an English page keeps today’s font and requests no font file @regression', async ({ page }) => {
    const requested = recordFontRequests(page)
    await openMockWorkspace(page, { path: '/policies' })
    await page.waitForLoadState('networkidle')

    const english = await page.evaluate(() => ({
      lang: document.documentElement.lang,
      family: getComputedStyle(document.documentElement).fontFamily,
    }))
    expect(english.lang).toBe('en')
    expect(english.family).toMatch(/^Inter, ui-sans-serif, system-ui, -apple-system, (?:BlinkMacSystemFont|"system-ui"), "Segoe UI", sans-serif$/)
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
      const sample = document.createElement('p')
      sample.id = 'thai-sample'
      sample.textContent = text
      document.body.append(sample)
      const heading = document.createElement('h1')
      heading.id = 'thai-heading'
      heading.textContent = 'นโยบาย'
      document.body.append(heading)
      const code = document.createElement('code')
      code.id = 'thai-code'
      code.textContent = 'นโยบาย'
      document.body.append(code)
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
        rootLineHeight: parseFloat(root.lineHeight) / parseFloat(root.fontSize),
        leadingXs: root.getPropertyValue('--leading-xs').trim(),
        leadingBase: root.getPropertyValue('--leading-base').trim(),
      }
    })
    expect(style.sample.family).toMatch(/^Anuphan, Inter, ui-sans-serif, system-ui, -apple-system, (?:BlinkMacSystemFont|"system-ui"), "Segoe UI", sans-serif$/)
    expect(style.sample.lineHeight).toBeGreaterThanOrEqual(1.5)
    expect(style.sample.letterSpacing).toBe('normal')
    expect(style.rootLineHeight).toBeGreaterThanOrEqual(1.5)
    expect(style.leadingXs).toBe('20px')
    expect(style.leadingBase).toBe('24px')
    // Headings get extra room and lose their negative tracking, including the app's own title.
    expect(style.heading.lineHeight).toBeGreaterThanOrEqual(1.38)
    expect(style.heading.letterSpacing).toBe('normal')
    expect(style.pageHeading.lineHeight).toBeGreaterThanOrEqual(1.38)
    expect(style.pageHeading.letterSpacing).toBe('normal')
    // Code stays monospace for Latin but still draws Thai with Anuphan first.
    expect(style.code.family).toMatch(/^Anuphan, ui-monospace, /)

    // Chromium's platform fonts say which face actually drew the characters.
    const client = await page.context().newCDPSession(page)
    await client.send('DOM.enable')
    await client.send('CSS.enable')
    const { root } = await client.send('DOM.getDocument')
    const { nodeId } = await client.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#thai-sample' })
    const { fonts } = await client.send('CSS.getPlatformFontsForNode', { nodeId })
    const drawn = fonts.reduce((count, font) => count + (font.familyName === 'Anuphan' ? font.glyphCount : 0), 0)
    expect(drawn).toBeGreaterThan(0)
  })
})
