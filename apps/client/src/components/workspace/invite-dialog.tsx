import { useState, type FormEvent } from 'react'
import { AlertCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { BRAND } from '@/constants/brand'
import './invite-dialog.css'

type InviteDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceName: string
  busy: boolean
  invite: (email: string) => Promise<unknown>
}

export function InviteDialog({ open, onOpenChange, workspaceName, busy, invite }: InviteDialogProps) {
  return <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next) }}>
    <DialogContent>
      <DialogHeader><DialogTitle>Invite a member</DialogTitle><DialogDescription>Send an invitation to an existing {BRAND.name} account. They join {workspaceName} as a Reviewer once they accept it. For new teammates, share a join code instead.</DialogDescription></DialogHeader>
      {/* The dialog unmounts its content when closed, so the form starts empty every time. */}
      <InviteForm busy={busy} invite={invite} close={() => onOpenChange(false)} />
    </DialogContent>
  </Dialog>
}

function InviteForm({ busy, invite, close }: { busy: boolean; invite: InviteDialogProps['invite']; close: () => void }) {
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    try {
      await invite(email.trim())
      toast.success('Invitation sent', { description: 'They get access to this workspace once they accept it.' })
      close()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Please try again.') }
  }

  return <form className="team-invite-form" onSubmit={(event) => void submit(event)}>
    {error && <Alert id="team-invite-error" variant="destructive"><AlertCircle /><AlertDescription>{error}</AlertDescription></Alert>}
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor="team-invite-email">Email address</FieldLabel>
        <Input id="team-invite-email" type="email" autoComplete="email" required maxLength={254} placeholder="name@company.com" value={email} aria-describedby={error ? 'team-invite-error' : undefined} onChange={(event) => { setEmail(event.target.value); setError('') }} />
        <FieldDescription>Only registered accounts can be invited by email. They always join as a Reviewer; the workspace owner can promote them later. Share a join code for someone who doesn’t have an account yet.</FieldDescription>
      </Field>
    </FieldGroup>
    <DialogFooter>
      <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
      <Button type="submit" className="primary-action" disabled={busy || !email.trim()}>{busy ? 'Sending…' : 'Send invitation'}</Button>
    </DialogFooter>
  </form>
}
