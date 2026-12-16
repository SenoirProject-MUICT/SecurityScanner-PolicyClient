import { useRef } from 'react'
import { Ellipsis, MailPlus, Trash2, UserRound, UserRoundCheck, UserRoundX } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Avatar } from '@/components/ui/avatar'
import { isWorkspaceOwner, type AssignableRole, type WorkspaceMember } from '@/libs/workspaces'
import { RoleSelect } from './role-select'
import { roleNames } from './roles'

type MemberRowProps = {
  member: WorkspaceMember
  isSelf: boolean
  canManage: boolean
  busy: boolean
  onRoleChange: (role: AssignableRole, trigger: HTMLElement | null) => void
  onReactivate: () => void
  onDeactivate: (trigger: HTMLElement | null) => void
  onRemove: (trigger: HTMLElement | null) => void
}

export function MemberRow({ member, isSelf, canManage, busy, onRoleChange, onReactivate, onDeactivate, onRemove }: MemberRowProps) {
  const roleRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLButtonElement>(null)
  const name = member.name || member.email.split('@')[0]
  const added = new Date(member.createdAt)
  // Ownership moves only by transferring it, so the owner's row offers no role select and no actions.
  const isOwnerRow = isWorkspaceOwner(member.role)

  return <li className={`team-row${member.status === 'disabled' ? ' is-disabled' : ''}`}>
    <Avatar name={name.replace(/[._-]+/g, ' ') || 'Member'} src={member.avatarUrl} size={32} className="team-avatar" />
    <div className="team-identity">
      <span className="team-name"><strong>{name}</strong>{isSelf && <Badge variant="outline">You</Badge>}</span>
      <span className="team-email">{member.email || 'Email unavailable'}</span>
    </div>
    <div className="team-meta">
      {member.status !== 'active' && <Badge variant="outline" className={`team-status is-${member.status}`}>{member.status === 'invited' ? <MailPlus /> : <UserRound />}{member.status === 'invited' ? 'Invited' : 'Deactivated'}</Badge>}
      <span className="team-role">{canManage && !isOwnerRow
        ? <RoleSelect ref={roleRef} quiet label={`Role for ${member.email}`} value={member.role} readOnly={busy} onChange={(role) => { if (role !== member.role) onRoleChange(role, roleRef.current) }} />
        : roleNames[member.role]}</span>
      <time className="team-added" dateTime={member.createdAt} title={`Added ${added.toLocaleDateString()}`}><span className="sr-only">Added </span>{shortDate(added)}</time>
    </div>
    {canManage && !isOwnerRow && <DropdownMenu>
      <DropdownMenuTrigger render={<Button ref={menuRef} variant="ghost" size="icon-sm" className="team-menu" aria-label={`Actions for ${name}`} />}><Ellipsis /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {member.status !== 'invited' && <>
          {member.status === 'disabled'
            ? <DropdownMenuItem disabled={busy} onClick={onReactivate}><UserRoundCheck /> Reactivate</DropdownMenuItem>
            : <DropdownMenuItem disabled={busy} onClick={() => onDeactivate(menuRef.current)}><UserRoundX /> Deactivate</DropdownMenuItem>}
          <DropdownMenuSeparator />
        </>}
        <DropdownMenuItem className="team-menu-danger" disabled={busy} onClick={() => onRemove(menuRef.current)}><Trash2 /> {member.status === 'invited' ? 'Cancel invitation…' : 'Remove from workspace…'}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>}
  </li>
}

function shortDate(date: Date) {
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })
}
