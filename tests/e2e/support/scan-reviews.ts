import type { Page } from '@playwright/test'
import { expect, type Persona, type Team } from './fixtures'

/** Opens Security reviews as a persona, after connecting the mock GitHub so sample reviews exist. */
export async function openSecurityReviews(team: Team, persona: Persona = 'owner', viewport?: { width: number; height: number }, prepare?: (page: Page) => Promise<void>) {
  const page = await team.as(persona)
  await prepare?.(page)
  if (viewport) await page.setViewportSize(viewport)
  if (persona === 'owner') {
    await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
    await page.getByRole('button', { name: 'Connect GitHub' }).click()
    await expect(page.getByRole('region', { name: 'Repositories' })).toBeVisible()
  }
  await page.goto(`/${team.workspaceId}/security-reviews`)
  return page
}

export const reviewList = (page: Page) => page.getByRole('list', { name: 'Security reviews' })

/** Makes the mock server hand out reviews and scans in pages this small, so paging shows with few rows. */
export const withPageSize = (size: number) => (page: Page) => page.addInitScript((value) => sessionStorage.setItem('e2e-scan-page-size', String(value)), size)

/** Makes the mock server hand out pages of `size` rows and stops the client after `maxPages` pages, to reach the "incomplete" case. */
export const withPageLimit = (size: number, maxPages: number) => (page: Page) => page.addInitScript(([pageSize, max]) => { sessionStorage.setItem('e2e-scan-page-size', String(pageSize)); sessionStorage.setItem('e2e-scan-max-pages', String(max)) }, [size, maxPages])

/** Names the first finding's file in the mock scan. */
export const withFindingPath = (path: string) => (page: Page) => page.addInitScript((value) => sessionStorage.setItem('e2e-scan-finding-path', value), path)

/** How the mock server answers file reads: 'changed' (hash mismatch) or 'rate-limited' (429 with Retry-After). */
export const withFileMode = (mode: 'changed' | 'rate-limited' | 'newer-scan') => (page: Page) => page.addInitScript((value) => sessionStorage.setItem('e2e-scan-file-mode', value), mode)

/** How the mock server's delivery of a decision to GitHub ends: 'sent' (default) is not set. */
export const withGithubDelivery = (mode: 'pending' | 'failed' | 'permission' | 'outdated') => (page: Page) => page.addInitScript((value) => sessionStorage.setItem('e2e-scan-github', value), mode)

/** Makes the mock repositories report a scanner workflow that cannot read Zentra's decision. */
export const withOldWorkflow = (page: Page) => page.addInitScript(() => sessionStorage.setItem('e2e-scanner-old-workflow', '1'))

/** Makes the mock's decided reviews ones whose decision was reused for an identical scan. */
export const withReusedDecision = (page: Page) => page.addInitScript(() => sessionStorage.setItem('e2e-scan-reused', '1'))

/** Every read of the clock is later than the one before, as on a slow machine, so no two sample times are equal. */
export const withTickingClock = (page: Page) => page.addInitScript(() => {
  const real = Date.now
  let last = 0
  Date.now = () => (last = Math.max(real(), last + 1))
})

/** A push while the page is open: the mock's reviews move to a newer scan, as the database would. */
export async function moveToNewerScan(page: Page, reviewTitleNumber: number) {
  await page.evaluate((number) => {
    const key = 'policy-desk.scan-reviews.v1'
    const store = JSON.parse(window.localStorage.getItem(key)!) as { reviews: Record<string, Array<{ pr_number: number; scan_run_id: string }>> }
    for (const review of Object.values(store.reviews).flat()) if (review.pr_number === number) review.scan_run_id = `${review.scan_run_id}-newer`
    window.localStorage.setItem(key, JSON.stringify(store))
  }, reviewTitleNumber)
}

/** Another reviewer saves "Risky" on a review while this page holds it open. */
export async function decideElsewhere(page: Page, reviewTitleNumber: number) {
  await page.evaluate((number) => {
    const key = 'policy-desk.scan-reviews.v1'
    const store = JSON.parse(window.localStorage.getItem(key)!) as { reviews: Record<string, Array<Record<string, unknown>>> }
    for (const reviews of Object.values(store.reviews)) for (const review of reviews.filter((item) => item.pr_number === number)) {
      Object.assign(review, { decision: 'risky', risk_type_keys: ['data-exfiltration'], severity: 'high', reason: 'Reads the credentials file.', risk_type_version: 1, revision: Number(review.revision) + 1, decided_by: reviews[1]!.assignee_id, decided_at: new Date().toISOString(), decision_scan_run_id: review.scan_run_id })
    }
    window.localStorage.setItem(key, JSON.stringify(store))
  }, reviewTitleNumber)
}

/** The network drops and returns after the loaded data has gone stale, so the page reads it again. Needs `page.clock`. */
export async function reconnect(page: Page) {
  await page.clock.fastForward('00:31')
  await page.context().setOffline(true)
  await page.context().setOffline(false)
}

/** Makes the mock say the signed-in person opened the pull request ('own'), the same with nobody else able to decide ('own-alone'), or has no linked GitHub account ('link'). */
export const withApproval = (mode: 'own' | 'own-alone' | 'link') => (page: Page) => page.addInitScript((value) => sessionStorage.setItem('e2e-scan-approval', value), mode)
