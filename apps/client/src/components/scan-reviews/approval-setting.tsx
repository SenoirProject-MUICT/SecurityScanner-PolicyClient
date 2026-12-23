import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router'
import { toast } from 'sonner'
import { Switch } from '@/components/ui/switch'
import { useReviewSettings } from '@/libs/scan-reviews/hooks'

/** `ready` once the list above has loaded, so a link to the switch lands where it stays. */
export function ApprovalSetting({ canManage, ready }: { canManage: boolean; ready: boolean }) {
  const { settings, save } = useReviewSettings()
  const section = useRef<HTMLElement>(null)
  const { hash } = useLocation()
  const linked = hash === '#self-approval' && ready && Boolean(settings)
  useEffect(() => {
    if (!linked) return
    const control = section.current?.querySelector<HTMLElement>('[role="switch"]')
    control?.scrollIntoView({ block: 'center' })
    control?.focus({ preventScroll: true })
  }, [linked])
  if (!settings) return null
  const checked = save.isPending ? save.variables : settings.allow_self_approval
  return <section ref={section} aria-labelledby="approvals-heading" className="mt-10 max-w-xl border-t pt-6">
    <h2 id="approvals-heading" className="text-[length:var(--type-base)] font-semibold">Approvals</h2>
    <div className="mt-3 flex items-start justify-between gap-4">
      <div>
        <label htmlFor="self-approval" className="block font-medium">Let people approve their own pull requests</label>
        <p id="self-approval-help" className="text-[length:var(--type-sm)] text-muted-foreground">{canManage ? 'When off, someone other than the author has to mark a pull request safe.' : 'When off, someone other than the author has to mark a pull request safe. Only the workspace owner can change this.'}</p>
      </div>
      <Switch id="self-approval" checked={checked} readOnly={!canManage || save.isPending} aria-describedby="self-approval-help" onCheckedChange={(next) => save.mutate(next, { onError: (error) => toast.error(error.message) })} />
    </div>
  </section>
}
