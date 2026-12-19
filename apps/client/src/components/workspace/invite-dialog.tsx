import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AlertCircle } from 'lucide-react'
import { cn } from 'cn'
import { toast } from 'sonner'
import { SheetGrab } from '@/components/shell/sheet-grab'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Avatar } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { LoadingStatus } from '@/components/ui/loading-status'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import type { CreatedWorkspaceJoinCode, WorkspaceMember } from '@/libs/workspaces'
import { useWorkspaceJoinCodes, useWorkspaceMembers } from '@/libs/workspaces/hooks'
import { roleLabels } from '@/libs/workspaces/permissions'
import { useAuth } from '@/stores/auth-store'
import './invite-dialog.css'

type InviteDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceName: string
  busy: boolean
  invite: (email: string) => Promise<unknown>
}

export function InviteDialog({ open, onOpenChange, workspaceName, busy, invite }: InviteDialogProps) {
  const isMobile = useIsMobile()
  const handleOpenChange = (next: boolean) => { if (!busy) onOpenChange(next) }
  const close = () => onOpenChange(false)

  if (isMobile) {
    return <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent side="bottom" showCloseButton={!busy} className="invite-sheet">
        <SheetGrab onDismiss={() => { if (!busy) close() }} />
        <SheetHeader className="invite-dialog-header">
          <SheetTitle>Invite a member</SheetTitle>
          <SheetDescription>Add teammates to {workspaceName}.</SheetDescription>
        </SheetHeader>
        {/* The sheet unmounts its content when closed, so the form and join code state reset each time. */}
        <InviteDialogBody busy={busy} invite={invite} close={close} />
      </SheetContent>
    </Sheet>
  }

  return <Dialog open={open} onOpenChange={handleOpenChange}>
    <DialogContent showCloseButton={!busy} className="invite-dialog">
      <DialogHeader className="invite-dialog-header">
        <DialogTitle>Invite a member</DialogTitle>
        <DialogDescription>Add teammates to {workspaceName}.</DialogDescription>
      </DialogHeader>
      {/* The dialog unmounts its content when closed, so the form and join code state reset each time. */}
      <InviteDialogBody busy={busy} invite={invite} close={close} />
    </DialogContent>
  </Dialog>
}

function InviteDialogBody({ busy, invite, close }: { busy: boolean; invite: InviteDialogProps['invite']; close: () => void }) {
  const { user } = useAuth()
  const { members, canManage, isLoading: membersLoading, error: membersError } = useWorkspaceMembers()
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')

  const isSelf = (member: WorkspaceMember) => Boolean(user?.id) && member.userId === user?.id
  const sortedMembers = [...members].sort((a, b) => memberRank(a, isSelf(a)) - memberRank(b, isSelf(b)))
  const activeCount = members.filter((member) => member.status === 'active').length
  const memberCountLabel = members.length === 0
    ? ''
    : activeCount === members.length
      ? `${activeCount}`
      : `${activeCount} active · ${members.length} total`

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    try {
      await invite(email.trim())
      toast.success('Invitation sent', { description: 'They get access to this workspace once they accept it.' })
      close()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Please try again.')
    }
  }

  return <>
    <section className="invite-members-section" aria-label="Workspace roster">
      <div className="invite-section-head">
        <span className="invite-section-title">Members</span>
        {!membersLoading && memberCountLabel && <span className="invite-section-count">{memberCountLabel}</span>}
      </div>
      {membersLoading && members.length === 0
        ? <LoadingStatus className="invite-members-loading" label="Loading workspace members">
          {[0, 1].map((item) => <div className="invite-member-skeleton" key={item}>
            <Skeleton className="size-8 rounded-full" />
            <div className="invite-member-skeleton-copy">
              <Skeleton className="h-3 w-28" />
              <Skeleton className="h-2.5 w-40 max-w-full" />
            </div>
          </div>)}
        </LoadingStatus>
        : membersError && members.length === 0
          ? <p className="invite-members-fallback">Couldn’t load current members.</p>
          : sortedMembers.length > 0 && <ScrollArea className="invite-members-scroll" viewportClassName="invite-members-viewport">
            <ul className="invite-member-list" aria-label="Current workspace members">
              {sortedMembers.map((member) => {
                const self = isSelf(member)
                const displayName = member.name || member.email.split('@')[0] || 'Workspace member'
                return <li key={member.id} className={cn('invite-member-row', member.status === 'disabled' && 'is-disabled')}>
                  <Avatar name={displayName} size={32} shape="person" />
                  <div className="invite-member-identity">
                    <strong className="invite-member-name" title={displayName}>{displayName}</strong>
                    <span className="invite-member-email" title={member.email}>{member.email || 'Email unavailable'}</span>
                  </div>
                  {self
                    ? <Badge variant="secondary" className="invite-member-badge is-self">You, {roleLabels[member.role]}</Badge>
                    : member.status === 'invited'
                      ? <Badge variant="outline" className="invite-member-badge is-invited">Invited</Badge>
                      : member.status === 'disabled'
                        ? <Badge variant="outline" className="invite-member-badge is-disabled">Deactivated</Badge>
                        : <Badge variant="outline" className="invite-member-badge">{roleLabels[member.role]}</Badge>}
                </li>
              })}
            </ul>
          </ScrollArea>}
    </section>

    <form className="invite-email-form" onSubmit={(event) => void submit(event)}>
      {error && <Alert id="team-invite-error" variant="destructive"><AlertCircle /><AlertDescription>{error}</AlertDescription></Alert>}
      <FieldGroup>
        <Field data-invalid={error ? true : undefined}>
          <FieldLabel htmlFor="team-invite-email">Email address</FieldLabel>
          <div className="invite-email-row">
            <Input
              id="team-invite-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect="off"
              enterKeyHint="send"
              required
              maxLength={254}
              placeholder="name@company.com"
              value={email}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'team-invite-error team-invite-hint' : 'team-invite-hint'}
              onChange={(event) => { setEmail(event.target.value); setError('') }}
            />
            <Button type="submit" className="primary-action invite-send-button" disabled={busy || !email.trim()}>
              {busy ? 'Sending…' : 'Send invitation'}
            </Button>
          </div>
          <FieldDescription id="team-invite-hint">
            Only registered accounts can be invited by email—they join as a Reviewer once they accept. Share a join code for people without an account.
          </FieldDescription>
        </Field>
      </FieldGroup>
    </form>

    {canManage && <InviteJoinCodeSection />}
  </>
}

function InviteJoinCodeSection() {
  const { codes, isLoading, error: loadError, create, reveal } = useWorkspaceJoinCodes()
  const [now, setNow] = useState(() => Date.now())
  const [revealed, setRevealed] = useState<{ id: string; value: string } | null>(null)
  const [createdCode, setCreatedCode] = useState<CreatedWorkspaceJoinCode | null>(null)
  const [codeError, setCodeError] = useState('')
  const [creating, setCreating] = useState(false)
  const [copied, setCopied] = useState(false)
  const attemptedIdRef = useRef<string | null>(null)

  const activeCode = [...codes]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .find((code) => !code.revokedAt && Date.parse(code.expiresAt) > now && code.codeAvailable) ?? null

  const fallbackCreated = createdCode && !createdCode.revokedAt && Date.parse(createdCode.expiresAt) > now ? createdCode : null
  const currentCode = activeCode ?? fallbackCreated
  const activeCodeId = activeCode?.id ?? null
  const shownCode = currentCode && revealed?.id === currentCode.id
    ? revealed.value
    : fallbackCreated && currentCode?.id === fallbackCreated.id
      ? fallbackCreated.code
      : ''

  useEffect(() => {
    if (!activeCodeId || attemptedIdRef.current === activeCodeId) return
    if (revealed?.id === activeCodeId) {
      attemptedIdRef.current = activeCodeId
      return
    }
    attemptedIdRef.current = activeCodeId
    let cancelled = false
    reveal(activeCodeId)
      .then((value) => {
        if (!cancelled) {
          setRevealed({ id: activeCodeId, value })
          setCodeError('')
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setCodeError(cause instanceof Error ? cause.message : 'Could not load join code.')
        }
      })
    return () => { cancelled = true }
  }, [activeCodeId, reveal, revealed?.id])

  async function handleCreate() {
    setCreating(true)
    setCodeError('')
    try {
      const created = await create(7)
      setNow(Date.now())
      setCreatedCode(created)
      setRevealed({ id: created.id, value: created.code })
      attemptedIdRef.current = created.id
      setCopied(false)
    } catch (cause) {
      setCodeError(cause instanceof Error ? cause.message : 'Could not create join code.')
    } finally {
      setCreating(false)
    }
  }

  const displayedError = codeError || loadError

  return <section className="invite-code-section" aria-label="Workspace join code">
    <div className="invite-section-head">
      <span className="invite-section-title">Or share a join code</span>
      {currentCode && <span className="invite-section-count">Expires {formatExpiryDate(currentCode.expiresAt)}</span>}
    </div>

    {shownCode
      ? <div className="invite-code-box">
        <code className="invite-code-value" aria-label="Workspace join code">{shownCode}</code>
        <CopyButton
          type="button"
          size="sm"
          variant="default"
          className="primary-action invite-copy-button"
          content={shownCode}
          aria-label={copied ? 'Join code copied' : 'Copy join code'}
          onCopyChange={(next) => {
            setCopied(next)
            if (next) toast.success('Join code copied')
          }}
          onCopyError={() => toast.error('Could not copy the join code')}
        >
          {copied ? 'Copied' : 'Copy'}
        </CopyButton>
      </div>
      : currentCode
        ? <div className="invite-code-placeholder">
          <span className="invite-code-muted">{displayedError ? 'Join code unavailable.' : 'Loading join code…'}</span>
        </div>
        : isLoading
          ? <div className="invite-code-placeholder">
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
          : <div className="invite-code-empty">
            <span className="invite-code-muted">No active join code yet</span>
            <Button type="button" size="sm" variant="outline" disabled={creating} onClick={() => void handleCreate()}>
              {creating ? 'Creating…' : 'Create join code'}
            </Button>
          </div>}

    {displayedError && <p role="alert" className="invite-code-error">{displayedError}</p>}
  </section>
}

function memberRank(member: WorkspaceMember, self: boolean) {
  if (self) return 0
  if (member.status === 'active') return 1
  if (member.status === 'invited') return 2
  return 3
}

function formatExpiryDate(value: string) {
  const date = new Date(value)
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
  })
}
