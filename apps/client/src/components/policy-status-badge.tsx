import { CircleCheck, CircleDashed, CircleMinus, CircleX, Clock, Contrast } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@/components/ui/badge'
import { getPolicyLifecycle, type Policy } from '@/libs/policies'
import './policy-status-badge.css'

type PolicyLifecycle = ReturnType<typeof getPolicyLifecycle>

const statusIcons = { draft: CircleDashed, active: CircleCheck, pending: Contrast, scheduled: Clock, rejected: CircleX, inactive: CircleMinus }
const LIFECYCLE_LABEL_KEY = {
  active: 'status.lifecycle.active',
  scheduled: 'status.lifecycle.scheduled',
  pending: 'status.lifecycle.pending',
  rejected: 'status.lifecycle.rejected',
  draft: 'status.lifecycle.draft',
  inactive: 'status.lifecycle.inactive',
} as const

/** Mark-only shape per status, so lifecycle state never relies on colour alone. */
export function PolicyStatusMark({ status, className }: { status: PolicyLifecycle; className?: string }) {
  const Icon = statusIcons[status]
  return <Icon className={`policy-status-mark status-${status}${className ? ` ${className}` : ''}`} aria-hidden="true" />
}

/** `icon` swaps the dot for a shape per status, so the status does not rest on colour alone. */
export function PolicyStatusBadge({ policy, icon = false }: { policy: Policy; icon?: boolean }) {
  const { t } = useTranslation('policies')
  const status = getPolicyLifecycle(policy)
  const Icon = statusIcons[status]
  return <Badge className={`policy-status status-${status}${icon ? ' has-icon [&>svg]:size-3.5!' : ''}`}>{icon ? <Icon aria-hidden="true" /> : <span />}{t(LIFECYCLE_LABEL_KEY[status])}</Badge>
}
