import { TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/libs/utils'

export function SettingsUnavailableNotice({ id, message, className, onRetry }: { id?: string; message: string; className?: string; onRetry: () => void }) {
  return <div id={id} className={cn('policy-approval-notice items-center', className)} role="alert">
    <TriangleAlert aria-hidden="true" /><span className="min-w-0 flex-1">{message}</span>
    <Button type="button" variant="outline" size="sm" onClick={onRetry}>Retry</Button>
  </div>
}
