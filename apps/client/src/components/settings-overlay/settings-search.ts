import { SECTIONS, type SectionDef, type SectionId } from './sections'

export type SearchResult = { sectionId: SectionId; sectionLabel: string; rowId: string | null; label: string }

const words = (text: string) => text.toLowerCase().split(/[^a-z0-9’']+/).filter(Boolean)

/**
 * Every query word must start a word in the label, the keywords or the section name. Exact label
 * prefixes rank first, then label matches, then keyword matches. At most 12 results.
 */
export function searchSettings(query: string, sections: SectionDef[] = SECTIONS): SearchResult[] {
  const needles = words(query)
  if (!needles.length) return []
  const scored: Array<SearchResult & { score: number }> = []
  for (const section of sections) {
    const entries = [
      { rowId: null, label: section.label, keywords: section.keywords },
      ...section.rows.map((row) => ({ rowId: row.rowId, label: row.label, keywords: row.keywords })),
    ]
    for (const entry of entries) {
      const labelWords = words(`${entry.label} ${section.label}`)
      const keywordWords = words(entry.keywords.join(' '))
      const matches = (list: string[], needle: string) => list.some((word) => word.startsWith(needle))
      if (!needles.every((needle) => matches(labelWords, needle) || matches(keywordWords, needle))) continue
      const label = entry.label.toLowerCase()
      const score = label.startsWith(query.trim().toLowerCase()) ? 0 : needles.every((needle) => matches(words(entry.label), needle)) ? 1 : 2
      scored.push({ sectionId: section.id, sectionLabel: section.label, rowId: entry.rowId, label: entry.label, score })
    }
  }
  return scored.sort((a, b) => a.score - b.score).slice(0, 12).map((entry) => ({ sectionId: entry.sectionId, sectionLabel: entry.sectionLabel, rowId: entry.rowId, label: entry.label }))
}
