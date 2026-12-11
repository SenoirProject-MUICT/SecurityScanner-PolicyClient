import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ReleaseList } from '@/components/release-list'
import { BRAND } from '@/constants/brand'
import { startUpdate, UpdateRefused, type UpdateInfo } from '@/libs/updates/api'
import { useUpdateStore } from '@/stores/update-store'
import './updates.css'

type Props = { info: UpdateInfo; workspaceId: string; open: boolean; onOpenChange: (open: boolean) => void }

/** First what changes, then a confirmation with the Update button. */
export function UpdateDialog({ info, workspaceId, open, onOpenChange }: Props) {
  const begin = useUpdateStore((state) => state.begin)
  const [confirming, setConfirming] = useState(false)
  const [starting, setStarting] = useState(false)
  const [problem, setProblem] = useState<{ message: string; manualSteps: string[] } | null>(null)
  const release = info.latest
  if (!release) return null

  async function update(version: string) {
    setStarting(true)
    setProblem(null)
    try {
      begin(await startUpdate(workspaceId, version))
    } catch (cause) {
      setProblem({ message: cause instanceof Error ? cause.message : 'The update could not start.', manualSteps: cause instanceof UpdateRefused ? cause.manualSteps : [] })
      setStarting(false)
    }
  }

  function change(next: boolean) {
    if (starting) return
    if (!next) { setConfirming(false); setProblem(null) }
    onOpenChange(next)
  }

  const manualSteps = problem?.manualSteps.length ? problem.manualSteps : info.manualSteps
  const count = info.releases.length
  const breaking = info.releases.some((item) => item.breaking)
  const migrations = info.releases.some((item) => item.hasMigrations)

  return <Dialog open={open} onOpenChange={change}>
    <DialogContent className="update-dialog sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>Update to v{release.version}</DialogTitle>
        <DialogDescription>You have v{info.currentVersion}. {count === 1 ? 'This release is' : `These ${count} releases are`} new to you.</DialogDescription>
      </DialogHeader>
      {confirming
        ? <ul className="update-facts">
          <li>{BRAND.name} stops for a few minutes, so everyone using it should save first.</li>
          {migrations && <li>The database changes. It is backed up first, and restored if the update fails.</li>}
          {breaking && <li><strong>Includes breaking changes.</strong> Check the release notes for anything you need to do.</li>}
        </ul>
        : <section aria-label="Changes" className="update-changes" tabIndex={0}><ReleaseList releases={info.releases} /></section>}
      {(problem || info.blockedReason) && <div className="update-problem" role="alert">
        <p>{problem?.message ?? info.blockedReason}</p>
        {manualSteps.length > 0 && <>
          <p>To update by hand:</p>
          <ol>{manualSteps.map((line) => <li key={line}><code>{line}</code></li>)}</ol>
        </>}
      </div>}
      <DialogFooter>
        {confirming
          ? <Button variant="outline" disabled={starting} onClick={() => { setConfirming(false); setProblem(null) }}>Back</Button>
          : <Button variant="outline" onClick={() => change(false)}>Not now</Button>}
        {info.canUpdate && !confirming && <Button className="primary-action" onClick={() => setConfirming(true)}>Continue</Button>}
        {info.canUpdate && confirming && <Button className="primary-action" focusableWhenDisabled disabled={starting} onClick={() => void update(release.tag)}>{starting ? 'Checking…' : 'Update'}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
