import { ChevronDown, UserRoundCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

export type ReviewerOption = { userId: string; name: string; open: number }

/** Take for yourself or reassign. The count and the "fewest" mark follow the server's own assignment rule. */
export function AssigneeMenu({ reviewers, fewest, currentUserId, assigneeId, label, disabled, onAssign }: {
  reviewers: ReviewerOption[]
  fewest: number
  currentUserId: string | null
  assigneeId: string | null
  label: string
  disabled?: boolean
  onAssign: (userId: string) => void
}) {
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="outline" size="sm" disabled={disabled} className="max-sm:h-11" aria-label={`Reassign ${label}`} />}>
      <UserRoundCheck aria-hidden="true" className="size-4" />{assigneeId ? 'Reassign' : 'Assign'}<ChevronDown aria-hidden="true" className="size-3.5 text-muted-foreground" />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-72">
      <DropdownMenuGroup>
        <DropdownMenuLabel>Reassign to</DropdownMenuLabel>
        {reviewers.map((reviewer) => <DropdownMenuItem key={reviewer.userId} disabled={reviewer.userId === assigneeId} onClick={() => onAssign(reviewer.userId)}>
          <span className="flex min-w-0 flex-col"><span className="truncate">{reviewer.name}{reviewer.userId === currentUserId ? ' (you)' : ''}</span><span className="text-xs text-muted-foreground">{reviewer.open} open{reviewer.open === fewest ? ' · fewest' : ''}{reviewer.userId === assigneeId ? ' · current' : ''}</span></span>
        </DropdownMenuItem>)}
      </DropdownMenuGroup>
      <p className="px-2 py-1.5 text-xs text-muted-foreground">The change is kept in the review’s history.</p>
    </DropdownMenuContent>
  </DropdownMenu>
}
