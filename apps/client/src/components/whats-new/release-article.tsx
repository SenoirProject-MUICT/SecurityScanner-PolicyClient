import { Markdown } from '@/libs/updates/markdown'
import type { WhatsNewRelease } from '@/libs/releases/api'
import { fallbackNotes, summarizeRelease } from './highlights'

/** A release read like a short article. Notes only ever pass through the safe markdown renderer. */
export function ReleaseBody({ release }: { release: WhatsNewRelease }) {
  const summary = summarizeRelease(release.notes)
  if (summary.highlights.length < 2) return <div className="release-notes-markdown"><Markdown source={fallbackNotes(release.notes)} /></div>
  return <>
    {summary.lede && <p className="release-lede">{summary.lede}</p>}
    <hr className="release-rule" />
    <div className="release-highlights">
      {summary.highlights.map((item, index) => <div key={index}>
        <h3>{item.title}</h3>
        {item.text && <p>{item.text}</p>}
      </div>)}
    </div>
    {summary.fixes.length > 0 && <>
      <hr className="release-rule" />
      <h3 className="release-fixed-title">Also fixed</h3>
      <ul className="release-fixed">{summary.fixes.map((fix, index) => <li key={index}>{fix}</li>)}</ul>
    </>}
  </>
}

