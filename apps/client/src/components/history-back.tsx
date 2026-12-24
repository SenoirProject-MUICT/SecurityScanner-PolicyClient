import { Link } from 'react-router'
import type { CameBack } from '@/libs/disconnected-history/came-back'
import { withWorkspaceId } from '@/libs/workspaces/navigation'

const link = 'text-foreground underline underline-offset-2'
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`

/** The sentence in the import notice that says what a reconnect brought back. `manageUrl`: null unless this person may change the App's access. */
export function HistoryBack({ back, manageUrl, workspaceId }: { back: CameBack; manageUrl: string | null; workspaceId: string }) {
  const returned = back.repositoryIds.size
  return <p>
    {back.missing
      ? <><strong className="text-foreground">Your history is back for {returned} of {plural(returned + back.missing, 'repository', 'repositories')}.</strong>{' '}
        The GitHub App can’t see {back.missing === 1 ? 'the other one, so it stays' : `the other ${back.missing}, so they stay`} disconnected.{' '}
        <Link className={link} to={withWorkspaceId('/repositories?view=repositories&show=disconnected', workspaceId)}>View {back.missing === 1 ? 'it' : 'them'}</Link>
        {manageUrl && <> or <a className={link} href={manageUrl} target="_blank" rel="noreferrer">give access on GitHub</a></>}.</>
      : <><strong className="text-foreground">Your history is back:</strong> {plural(back.scans, 'scan')}{back.reviews > 0 && <> and {plural(back.reviews, 'review')}</>} in {plural(returned, 'repository', 'repositories')}.
        {back.onHold > 0 && <> {plural(back.onHold, 'review')} on hold can be decided again. <Link className={link} to={withWorkspaceId('/security-reviews?tab=open', workspaceId)}>Open {back.onHold === 1 ? 'it' : 'them'}</Link></>}</>}
  </p>
}
