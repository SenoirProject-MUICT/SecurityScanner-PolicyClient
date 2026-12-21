export const PAGE_SIZE = 100
/** Reviews have no server limit on how far back to read; this stops a runaway read at 20,000 rows. */
export const MAX_REVIEW_PAGES = 200
/** The scan history endpoint accepts offsets up to 100,000, so 1,000 pages of 100 is its boundary. */
export const MAX_SCAN_PAGES = 1000

type FetchPage<T> = (offset: number, limit: number) => Promise<T[]>

/**
 * Reads pages until the list ends or `maxPages` is reached. `complete` is false when it stopped at the
 * cap with more rows possibly left, so the screen can say so instead of treating the rows as everything.
 */
export async function readAllPages<T>(fetchPage: FetchPage<T>, pageSize = PAGE_SIZE, maxPages = MAX_REVIEW_PAGES): Promise<{ items: T[]; complete: boolean }> {
  const items: T[] = []
  for (let page = 0; page < maxPages; page++) {
    const rows = await fetchPage(page * pageSize, pageSize)
    items.push(...rows)
    if (rows.length < pageSize) return { items, complete: true }
  }
  return { items, complete: false }
}

/** Pages a list until one item matches. `complete` is false when the cap stopped the search before the list ended. */
export async function findInPages<T>(fetchPage: FetchPage<T>, match: (item: T) => boolean, pageSize = PAGE_SIZE, maxPages = MAX_SCAN_PAGES): Promise<{ item: T | null; complete: boolean }> {
  for (let page = 0; page < maxPages; page++) {
    const rows = await fetchPage(page * pageSize, pageSize)
    const item = rows.find(match)
    if (item) return { item, complete: true }
    if (rows.length < pageSize) return { item: null, complete: true }
  }
  return { item: null, complete: false }
}
