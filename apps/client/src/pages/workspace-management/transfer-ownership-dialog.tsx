import { useState } from 'react'
import { AlertCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { WorkspaceMember } from '@/libs/workspaces'
import { displayWorkspaceName } from '@/libs/workspaces'

type TransferOwnershipDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceName: string
  members: WorkspaceMember[]
  busy: boolean
  transfer: (memberId: string) => Promise<void>
}

/** The only way a workspace ever changes hands: an owner hands it to an active Security admin. */
export function TransferOwnershipDialog({ open, onOpenChange, workspaceName, members, busy, transfer }: TransferOwnershipDialogProps) {
  return <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next) }}>
    <DialogContent className="workspace-transfer-dialog">
      {/* The dialog unmounts its content when closed, so the form's state starts fresh every time it opens. */}
      <TransferOwnershipForm onOpenChange={onOpenChange} workspaceName={workspaceName} members={members} busy={busy} transfer={transfer} />
    </DialogContent>
  </Dialog>
}

function TransferOwnershipForm({ onOpenChange, workspaceName, members, busy, transfer }: Omit<TransferOwnershipDialogProps, 'open'>) {
  // Only an active Security admin can receive the workspace, the same rule the server re-verifies.
  const candidates = members.filter((member) => member.role === 'security_admin' && member.status === 'active')
  const [targetId, setTargetId] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState('')
  const target = candidates.find((member) => member.id === targetId)

  async function confirm() {
    if (!target || confirmation !== workspaceName) return
    setError('')
    try {
      await transfer(target.id)
      toast.success('Ownership transferred', { description: `${target.name} now owns ${displayWorkspaceName(workspaceName)}. You are a Security admin.` })
      onOpenChange(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not transfer ownership. Try again.')
    }
  }

  return <>
      <DialogHeader>
        <DialogTitle>Transfer ownership</DialogTitle>
        <DialogDescription>Hand {displayWorkspaceName(workspaceName)} to one of its active Security admins. They become the Owner; you become a Security admin. Only they can hand it back.</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-4">
        <Field>
          <FieldLabel>New owner</FieldLabel>
          <Select value={targetId || undefined} onValueChange={(value) => { if (value) setTargetId(value) }}>
            <SelectTrigger aria-label="New owner" className="w-full"><SelectValue placeholder="Choose a Security admin" /></SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              {candidates.map((member) => <SelectItem key={member.id} value={member.id}>{member.name} · {member.email}</SelectItem>)}
            </SelectContent>
          </Select>
          {target && <FieldDescription>{target.name} becomes the Owner of {displayWorkspaceName(workspaceName)}. You become a Security admin and keep managing policies, labels and code review.</FieldDescription>}
        </Field>
        <Field>
          <FieldLabel htmlFor="confirm-transfer-name">Type the workspace name to confirm</FieldLabel>
          <Input id="confirm-transfer-name" autoComplete="off" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} placeholder={workspaceName} />
        </Field>
        {error && <Alert variant="destructive"><AlertCircle /><AlertDescription>{error}</AlertDescription></Alert>}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button>
        <Button type="button" className="workspace-danger-confirm" disabled={busy || !target || confirmation !== workspaceName} onClick={() => void confirm()}>{busy ? 'Transferring…' : 'Transfer ownership'}</Button>
      </DialogFooter>
  </>
}
