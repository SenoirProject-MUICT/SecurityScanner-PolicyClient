import type { Ref } from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { WorkspaceRole } from '@/libs/workspaces'
import { roleNames } from './roles'

const roles: { value: WorkspaceRole; description: string }[] = [
  { value: 'security_admin', description: 'Manages policies, labels and repositories' },
  { value: 'reviewer', description: 'Views policies and code review; can’t change anything' },
]

type RoleSelectProps = {
  value: WorkspaceRole
  onChange: (role: WorkspaceRole) => void
  label: string
  id?: string
  ref?: Ref<HTMLButtonElement>
  /** Borderless until hovered or focused, for use inside a list row. */
  quiet?: boolean
  disabled?: boolean
  readOnly?: boolean
  title?: string
}

export function RoleSelect({ value, onChange, label, id, ref, quiet, disabled, readOnly, title }: RoleSelectProps) {
  return <Select items={roleNames} value={value} disabled={disabled} readOnly={readOnly} onValueChange={(next) => { if (next) onChange(next as WorkspaceRole) }}>
    <SelectTrigger ref={ref} id={id} aria-label={label} title={title} className={quiet ? 'team-quiet-select' : 'w-full'}><SelectValue /></SelectTrigger>
    <SelectContent align="start" alignItemWithTrigger={false} className="w-72">
      {roles.map((role) => <SelectItem key={role.value} value={role.value} className="py-1.5">
        <span className="team-role-option"><span>{roleNames[role.value]}</span><small>{role.description}</small></span>
      </SelectItem>)}
    </SelectContent>
  </Select>
}
