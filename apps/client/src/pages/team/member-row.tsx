import { useRef } from 'react'
import { Ellipsis, MailPlus, Trash2, UserRound, UserRoundCheck, UserRoundX } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { WorkspaceMember, WorkspaceRole } from '@/libs/workspaces'
import { RoleSelect } from './role-select'
import { roleNames } from './roles'

const ONLY_ADMIN = 'You’re the only active admin. Make someone else an admin first.'

type MemberRowProps = {
  member: WorkspaceMember
  isSelf: boolean
  isOnlyAdmin: boolean
  canManage: boolean
  busy: boolean
  onRoleChange: (role: WorkspaceRole, trigger: HTMLElement | null) => void
  onReactivate: () => void
  onDeactivate: (trigger: HTMLElement | null) => void
  onRemove: (trigger: HTMLElement | null) => void
}

export function MemberRow({ member, isSelf, isOnlyAdmin, canManage, busy, onRoleChange, onReactivate, onDeactivate, onRemove }: MemberRowProps) {
  const roleRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLButtonElement>(null)
  const name = member.name || member.email.split('@')[0]
  const added = new Date(member.createdAt)

  return <li className={`team-row${member.status === 'disabled' ? ' is-disabled' : ''}`}>
    <span className="team-avatar" aria-hidden="true">{initials(member.name || member.email)}</span>
    <div className="team-identity">
      <span className="team-name"><strong>{name}</strong>{isSelf && <Badge variant="outline">You</Badge>}</span>
      <span className="team-email">{member.email || 'Email unavailable'}</span>
    </div>
    <div className="team-meta">
      {member.status !== 'active' && <Badge variant="outline" className={`team-status is-${member.status}`}>{member.status === 'invited' ? <MailPlus /> : <UserRound />}{member.status === 'invited' ? 'Invited' : 'Deactivated'}</Badge>}
      <span className="team-role">{canManage
        ? <RoleSelect ref={roleRef} quiet label={`Role for ${member.email}`} value={member.role} disabled={isOnlyAdmin} readOnly={busy} title={isOnlyAdmin ? ONLY_ADMIN : undefined} onChange={(role) => { if (role !== member.role) onRoleChange(role, roleRef.current) }} />
        : roleNames[member.role]}</span>
      <time className="team-added" dateTime={member.createdAt} title={`Added ${added.toLocaleDateString()}`}><span className="sr-only">Added </span>{shortDate(added)}</time>
    </div>
    {canManage && <DropdownMenu>
      <DropdownMenuTrigger render={<Button ref={menuRef} variant="ghost" size="icon-sm" className="team-menu" aria-label={`Actions for ${name}`} />}><Ellipsis /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {member.status !== 'invited' && <>
          {member.status === 'disabled'
            ? <DropdownMenuItem disabled={busy} onClick={onReactivate}><UserRoundCheck /> Reactivate</DropdownMenuItem>
            : <DropdownMenuItem disabled={busy || isOnlyAdmin} onClick={() => onDeactivate(menuRef.current)}><UserRoundX /> Deactivate</DropdownMenuItem>}
          <DropdownMenuSeparator />
        </>}
        <DropdownMenuItem className="team-menu-danger" disabled={busy || isOnlyAdmin} onClick={() => onRemove(menuRef.current)}><Trash2 /> {member.status === 'invited' ? 'Cancel invitation…' : 'Remove from workspace…'}</DropdownMenuItem>
        {isOnlyAdmin && <><DropdownMenuSeparator /><DropdownMenuGroup><DropdownMenuLabel>{ONLY_ADMIN}</DropdownMenuLabel></DropdownMenuGroup></>}
      </DropdownMenuContent>
    </DropdownMenu>}
  </li>
}

function shortDate(date: Date) {
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })
}

function initials(value: string) { return value.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join('') || 'M' }
