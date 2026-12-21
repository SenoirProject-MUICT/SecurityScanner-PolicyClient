export const PAGE_SIZE = 100
export const MAX_PAGES = 50

type FetchPage<T> = (offset: number, limit: number) => Promise<T[]>

/** Reads every page of a list, so filters and counts work over the whole list and not just its first page. */
export async function readAllPages<T>(fetchPage: FetchPage<T>, pageSize = PAGE_SIZE): Promise<T[]> {
  const all: T[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const rows = await fetchPage(page * pageSize, pageSize)
    all.push(...rows)
    if (rows.length < pageSize) break
  }
  return all
}

/** Pages a list until one item matches; null when the list ends first. */
export async function findInPages<T>(fetchPage: FetchPage<T>, match: (item: T) => boolean, pageSize = PAGE_SIZE): Promise<T | null> {
  for (let page = 0; page < MAX_PAGES; page++) {
    const rows = await fetchPage(page * pageSize, pageSize)
    const found = rows.find(match)
    if (found) return found
    if (rows.length < pageSize) break
  }
  return null
}
