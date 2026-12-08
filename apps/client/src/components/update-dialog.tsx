import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { startUpdate, UpdateRefused, type UpdateInfo } from '@/libs/updates/api'
import { useUpdateStore } from '@/stores/update-store'
import './updates.css'

export function UpdateDialog({ info, workspaceId, open, onOpenChange }: { info: UpdateInfo; workspaceId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const begin = useUpdateStore((state) => state.begin)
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

  const manualSteps = problem?.manualSteps.length ? problem.manualSteps : info.manualSteps

  return <Dialog open={open} onOpenChange={(next) => { if (starting) return; if (!next) setProblem(null); onOpenChange(next) }}>
    <DialogContent className="update-dialog sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Update to v{release.version}</DialogTitle>
        <DialogDescription>You have v{info.currentVersion}. Policy Desk stops for a few minutes while it updates, so everyone using it should save first.</DialogDescription>
      </DialogHeader>
      <section aria-label="Release notes">
        <h3>Release notes</h3>
        <pre className="update-notes" tabIndex={0}>{release.notes.trim() || 'No notes for this release.'}</pre>
        {release.url && <a className="update-link" href={release.url} target="_blank" rel="noreferrer">View on GitHub</a>}
      </section>
      {(problem || info.blockedReason) && <div className="update-problem" role="alert">
        <p>{problem?.message ?? info.blockedReason}</p>
        {manualSteps.length > 0 && <>
          <p>To update by hand:</p>
          <ol>{manualSteps.map((line) => <li key={line}><code>{line}</code></li>)}</ol>
        </>}
      </div>}
      <DialogFooter>
        <Button variant="outline" disabled={starting} onClick={() => onOpenChange(false)}>Not now</Button>
        {info.canUpdate && <Button className="primary-action" focusableWhenDisabled disabled={starting} onClick={() => void update(release.tag)}>{starting ? 'Checking…' : 'Update'}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
