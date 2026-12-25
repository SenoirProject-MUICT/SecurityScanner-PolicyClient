import { CircleCheck, CircleDashed, CircleMinus, CircleX, Clock, Contrast } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { getPolicyLifecycle, policyLifecycleLabels, type Policy } from '@/libs/policies'
import './policy-status-badge.css'

type PolicyLifecycle = ReturnType<typeof getPolicyLifecycle>

const statusIcons = { draft: CircleDashed, active: CircleCheck, pending: Contrast, scheduled: Clock, rejected: CircleX, inactive: CircleMinus }

/** Mark-only shape per status, so lifecycle state never relies on colour alone. */
export function PolicyStatusMark({ status, className }: { status: PolicyLifecycle; className?: string }) {
  const Icon = statusIcons[status]
  return <Icon className={`policy-status-mark status-${status}${className ? ` ${className}` : ''}`} aria-hidden="true" />
}

/** `icon` swaps the dot for a shape per status, so the status does not rest on colour alone. */
export function PolicyStatusBadge({ policy, icon = false }: { policy: Policy; icon?: boolean }) {
  const status = getPolicyLifecycle(policy)
  const Icon = statusIcons[status]
  return <Badge className={`policy-status status-${status}${icon ? ' has-icon [&>svg]:size-3.5!' : ''}`}>{icon ? <Icon aria-hidden="true" /> : <span />}{policyLifecycleLabels[status]}</Badge>
}
