import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const script = path.resolve(__dirname, '../../../scripts/screenshot.ts')

test('@smoke screenshot gallery lists every captured page and shows its images', async ({ page, baseURL }) => {
  test.skip(test.info().project.name !== 'mock', 'The screenshot tooling runs on the mock project only.')
  const out = mkdtempSync(path.join(os.tmpdir(), 'zentra-tooling-gallery-'))
  try {
    execFileSync(process.execPath, [
      '--experimental-strip-types',
      '--disable-warning=ExperimentalWarning',
      '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
      script,
      '--routes', '/policies',
      '--gallery',
      '--base-url', baseURL!,
      '--out', out,
    ], { encoding: 'utf8', timeout: 180_000 })

    const gallery = path.join(out, 'gallery.html')
    expect(existsSync(gallery), 'gallery.html should exist').toBe(true)
    const html = readFileSync(gallery, 'utf8')
    expect(html).toContain('/policies')
    expect(html).toContain('policies-desktop-light.png')
    expect(html).toContain('policies-phone-dark.png')

    await page.goto(pathToFileURL(gallery).href)
    await expect(page.getByRole('heading', { name: 'Screenshot gallery' })).toBeVisible()
    await expect(page.locator('.shot img')).toHaveCount(4)
    const loaded = await page.locator('.shot img').evaluateAll((images) => images.every((image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0))
    expect(loaded, 'every gallery image should load').toBe(true)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})
