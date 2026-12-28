import { Database, ExternalLink, TriangleAlert } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { formatDayMonthYear } from '@/libs/format'
import type { Release } from '@/libs/updates/api'
import { Markdown } from '@/libs/updates/markdown'
import './updates.css'

const EXPANDED = 5

/** Releases, newest first. Beyond the first few they are folded away. */
export function ReleaseList({ releases, installed }: { releases: Release[]; installed?: string }) {
  const older = releases.slice(EXPANDED)
  return <div className="release-list">
    {releases.slice(0, EXPANDED).map((release) => <ReleaseEntry key={release.tag} release={release} installed={release.version === installed} />)}
    {older.length > 0 && <details>
      <summary>Show {older.length} older {older.length === 1 ? 'release' : 'releases'}</summary>
      <div className="release-list">{older.map((release) => <ReleaseEntry key={release.tag} release={release} installed={release.version === installed} />)}</div>
    </details>}
  </div>
}

function ReleaseEntry({ release, installed }: { release: Release; installed: boolean }) {
  return <article className="release-entry" aria-label={`Version ${release.version}`}>
    <header>
      <h3>v{release.version}</h3>
      {release.publishedAt && <time dateTime={release.publishedAt}>{formatDayMonthYear(release.publishedAt)}</time>}
      {installed && <Badge variant="outline">Installed</Badge>}
      {release.breaking && <Badge variant="destructive"><TriangleAlert aria-hidden="true" />Breaking changes</Badge>}
      {release.hasMigrations && <Badge variant="secondary"><Database aria-hidden="true" />Database changes</Badge>}
      {release.url && <a href={release.url} target="_blank" rel="noopener noreferrer">GitHub<ExternalLink aria-hidden="true" /><span className="sr-only"> release v{release.version}</span></a>}
    </header>
    {release.notes.trim() ? <Markdown source={release.notes} /> : <p className="release-empty">No notes for this release.</p>}
  </article>
}
