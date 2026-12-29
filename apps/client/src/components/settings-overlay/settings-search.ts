import i18n from '@/libs/i18n'
import { SECTIONS, type SectionDef, type SectionId } from './sections'

export type SearchResult = { sectionId: SectionId; sectionLabel: string; rowId: string | null; label: string }

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}’']+/u).filter(Boolean)

const tr = (key: string, fallback: string) => i18n.exists(`settings:${key}`, { lng: i18n.language })
  ? (i18n.t as unknown as (key: string, opts?: Record<string, unknown>) => string)(`settings:${key}`, { lng: i18n.language })
  : fallback

/**
 * Every query word must start a word in the label, the keywords or the section name. Exact label
 * prefixes rank first, then label matches, then keyword matches. At most 12 results.
 */
export function searchSettings(query: string, sections: SectionDef[] = SECTIONS): SearchResult[] {
  const needles = words(query)
  if (!needles.length) return []
  const scored: Array<SearchResult & { score: number }> = []
  for (const section of sections) {
    const sectionText = tr(`sections.${section.id}.label`, section.label)
    const entries = [
      { rowId: null, label: section.label, text: sectionText, keywords: section.keywords },
      ...section.rows.map((row) => ({ rowId: row.rowId, label: row.label, text: tr(`sections.${section.id}.rows.${row.rowId}`, row.label), keywords: row.keywords })),
    ]
    for (const entry of entries) {
      const labelWords = words(`${entry.text} ${entry.label} ${sectionText} ${section.label}`)
      const keywordWords = words(entry.keywords.join(' '))
      const matches = (list: string[], needle: string) => list.some((word) => word.startsWith(needle))
      if (!needles.every((needle) => matches(labelWords, needle) || matches(keywordWords, needle))) continue
      const label = entry.text.toLowerCase()
      const score = label.startsWith(query.trim().toLowerCase()) ? 0 : needles.every((needle) => matches(words(entry.text), needle)) ? 1 : 2
      scored.push({ sectionId: section.id, sectionLabel: sectionText, rowId: entry.rowId, label: entry.text, score })
    }
  }
  return scored.sort((a, b) => a.score - b.score).slice(0, 12).map((entry) => ({ sectionId: entry.sectionId, sectionLabel: entry.sectionLabel, rowId: entry.rowId, label: entry.label }))
}
