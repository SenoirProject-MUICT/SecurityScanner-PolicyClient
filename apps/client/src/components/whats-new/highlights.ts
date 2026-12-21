export type Highlight = { title: string; text: string }
export type ReleaseSummary = { lede: string; highlights: Highlight[]; fixes: string[] }

const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/
const strip = (value: string) => value.replace(/\*\*|__|`/g, '').trim()

/** The sheet's structure from a release body: the first paragraph, "## Highlights" items, "## Fixes" items. */
export function summarizeRelease(markdown: string): ReleaseSummary {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const lede: string[] = []
  const sections: Record<string, string[]> = {}
  let current: string | null = null
  let inLede = true
  for (const line of lines) {
    const match = heading.exec(line)
    if (match) { current = match[1].toLowerCase(); inLede = false; sections[current] ??= []; continue }
    if (current) { sections[current].push(line); continue }
    if (inLede) {
      if (line.trim()) lede.push(line.trim())
      else if (lede.length) inLede = false
    }
  }
  const items = (key: string) => (sections[key] ?? []).map((line) => /^\s*[-*]\s+(.*)$/.exec(line)?.[1]).filter((item): item is string => Boolean(item))
  const highlights = items('highlights').slice(0, 4).map((item) => {
    const bold = /^\*\*(.+?)\*\*\s*(?:[—–:-]\s*)?(.*)$/.exec(item)
    return bold ? { title: strip(bold[1]), text: strip(bold[2]) } : { title: strip(item), text: '' }
  })
  return { lede: lede.join(' ').replace(/\s+/g, ' '), highlights, fixes: items('fixes').slice(0, 3).map(strip) }
}

/** With fewer than two highlights the sheet falls back to the first lines of the notes. */
export function fallbackNotes(markdown: string, lines = 12) {
  return markdown.replace(/\r\n?/g, '\n').split('\n').slice(0, lines).join('\n')
}

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
export function formatReleaseDate(iso: string | null) {
  const date = iso ? new Date(iso) : null
  return date && !Number.isNaN(date.getTime()) ? dateFormat.format(date) : ''
}

export const releaseTitle = (release: { name: string; version: string }) => release.name || `Zentra ${release.version}`

export function releaseMeta(release: { version: string; publishedAt: string | null }) {
  const date = formatReleaseDate(release.publishedAt)
  return `Version ${release.version}${date ? ` · ${date}` : ''}`
}
