import { useState, type FormEvent } from 'react'
import { AlertCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import type { WorkspaceRole } from '@/libs/workspaces'
import { RoleSelect } from './role-select'

type InviteDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceName: string
  busy: boolean
  invite: (email: string, role: WorkspaceRole) => Promise<unknown>
}

export function InviteDialog({ open, onOpenChange, workspaceName, busy, invite }: InviteDialogProps) {
  return <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next) }}>
    <DialogContent>
      <DialogHeader><DialogTitle>Invite a member</DialogTitle><DialogDescription>Add an existing Policy Desk account to {workspaceName}. For new teammates, share a join code instead.</DialogDescription></DialogHeader>
      {/* The dialog unmounts its content when closed, so the form starts empty every time. */}
      <InviteForm busy={busy} invite={invite} close={() => onOpenChange(false)} />
    </DialogContent>
  </Dialog>
}

function InviteForm({ busy, invite, close }: { busy: boolean; invite: InviteDialogProps['invite']; close: () => void }) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<WorkspaceRole>('member')
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    try {
      await invite(email.trim(), role)
      toast.success('Member added', { description: 'They now have access to this workspace.' })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Please try again.') }
  }

  return <form className="team-invite-form" onSubmit={(event) => void submit(event)}>
    {error && <Alert id="team-invite-error" variant="destructive"><AlertCircle /><AlertDescription>{error}</AlertDescription></Alert>}
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor="team-invite-email">Email address</FieldLabel>
        <Input id="team-invite-email" type="email" autoComplete="email" required maxLength={254} placeholder="name@company.com" value={email} aria-describedby={error ? 'team-invite-error' : undefined} onChange={(event) => { setEmail(event.target.value); setError('') }} />
        <FieldDescription>Only registered accounts can be added by email. Share a join code for someone who doesn’t have an account yet.</FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="team-invite-role">Workspace role</FieldLabel>
        <RoleSelect id="team-invite-role" label="Workspace role" value={role} onChange={setRole} />
      </Field>
    </FieldGroup>
    <DialogFooter>
      <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
      <Button type="submit" className="primary-action" disabled={busy || !email.trim()}>{busy ? 'Adding member…' : 'Add member'}</Button>
    </DialogFooter>
  </form>
}
