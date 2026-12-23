import { toast } from 'sonner'
import { Switch } from '@/components/ui/switch'
import { useReviewSettings } from '@/libs/scan-reviews/hooks'

export function ApprovalSetting({ canManage }: { canManage: boolean }) {
  const { settings, save } = useReviewSettings()
  if (!settings) return null
  const checked = save.isPending ? save.variables : settings.allow_self_approval
  return <section aria-labelledby="approvals-heading" className="mt-10 max-w-xl border-t pt-6">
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
