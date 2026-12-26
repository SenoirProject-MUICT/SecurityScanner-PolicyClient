import { CircleHelp, KeyRound } from 'lucide-react'
import { BrandMark } from '@/components/brand-logo'
import { GithubIcon } from '@/components/github-icon'
import { Avatar } from '@/components/ui/avatar'
import { actingKind, actorName } from '@/libs/audit-log/describe'
import type { AuditEntry } from '@/libs/audit-log/types'
import './audit-log.css'

/** A person has a round avatar; a change from GitHub, Zentra or nobody known carries its own mark. */
export function ActorMark({ entry }: { entry: AuditEntry }) {
  const kind = actingKind(entry)
  if (kind === 'user' && entry.actor.name) return <Avatar name={actorName(entry)} size={24} className="audit-mark" />
  return <span className="audit-mark audit-mark-system" aria-hidden="true">
    {kind === 'webhook' ? <GithubIcon /> : kind === 'system' ? <BrandMark className="audit-brand" /> : kind === 'api_key' ? <KeyRound /> : <CircleHelp />}
  </span>
}
